use crate::{
    bindings::braino::plugin::host::{MailMessage, MailServer},
    egress::public_address,
};
use lettre::{
    message::{header::ContentType, Mailbox, MultiPart},
    transport::smtp::{
        authentication::Credentials,
        client::{Tls, TlsParameters},
    },
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use std::time::Duration;
use tokio::net::lookup_host;

/// The ports mail submission and relay use. A public server on any other port
/// is refused, so the permission cannot be turned into a general TCP client.
const PUBLIC_SMTP_PORTS: [u16; 4] = [25, 465, 587, 2525];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Security {
    Tls,
    StartTls,
    None,
}

/// Sends one message through the server the installation names, under the
/// same rules as HTTP egress: public addresses only, encrypted, unless the
/// operator lists the exact `host:port` as local.
pub(crate) async fn send_mail(
    server: MailServer,
    message: MailMessage,
    local_hosts: &[String],
    timeout: Duration,
) -> Result<String, String> {
    let host = server.host.trim().to_ascii_lowercase();
    if host.is_empty() || host.contains(['/', '@', ':', ' ']) {
        return Err("SMTP server is invalid".to_string());
    }
    let port = server.port;
    let local = local_hosts.contains(&format!("{host}:{port}"));
    let security = match server.security.as_str() {
        "tls" => Security::Tls,
        "starttls" => Security::StartTls,
        "none" => Security::None,
        _ => return Err("SMTP security is invalid".to_string()),
    };
    if security == Security::None && !local {
        return Err(
            "unencrypted SMTP is allowed only for a server the operator lists as local".to_string(),
        );
    }
    if !local && !PUBLIC_SMTP_PORTS.contains(&port) {
        return Err("SMTP port must be 25, 465, 587 or 2525".to_string());
    }

    let (email, message_id) = build_message(message)?;
    let address = lookup_host((host.as_str(), port))
        .await
        .map_err(|_| "SMTP server could not be resolved".to_string())?
        .find(|address| local || public_address(address.ip()))
        .ok_or_else(|| "SMTP server does not resolve to a public address".to_string())?;
    // Connect to the address just checked, and verify the certificate against
    // the name the owner typed, so DNS cannot be re-pointed between the two.
    let tls = || {
        TlsParameters::new_rustls(host.clone())
            .map_err(|_| "SMTP encryption is unavailable".to_string())
    };
    let mut transport =
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(address.ip().to_string())
            .port(port)
            .timeout(Some(timeout))
            .tls(match security {
                Security::Tls => Tls::Wrapper(tls()?),
                Security::StartTls => Tls::Required(tls()?),
                Security::None => Tls::None,
            });
    if let Some(password) = server.password.filter(|password| !password.is_empty()) {
        // Most providers log in with the sending address when no username is set.
        let username = server
            .username
            .filter(|username| !username.trim().is_empty())
            .unwrap_or_else(|| sender_address(&email));
        transport = transport.credentials(Credentials::new(username, password));
    }
    transport
        .build()
        .send(email)
        .await
        .map_err(|error| match error.status() {
            Some(code) => format!("SMTP server refused the message ({code})"),
            None if error.is_timeout() => "SMTP server did not answer in time".to_string(),
            None => "SMTP server could not be reached".to_string(),
        })?;
    Ok(message_id)
}

fn sender_address(email: &Message) -> String {
    email
        .envelope()
        .from()
        .map(ToString::to_string)
        .unwrap_or_default()
}

fn mailbox(value: &str, label: &str) -> Result<Mailbox, String> {
    value
        .trim()
        .parse()
        .map_err(|_| format!("{label} address is invalid"))
}

fn build_message(message: MailMessage) -> Result<(Message, String), String> {
    let sender = mailbox(&message.sender, "sender")?;
    let message_id = format!(
        "<{}@{}>",
        std::iter::repeat_with(fastrand::alphanumeric)
            .take(32)
            .collect::<String>(),
        sender.email.domain()
    );
    let mut builder = Message::builder()
        .from(sender)
        .subject(message.subject)
        .message_id(Some(message_id.clone()));
    for recipient in &message.to {
        builder = builder.to(mailbox(recipient, "recipient")?);
    }
    for reply_to in &message.reply_to {
        builder = builder.reply_to(mailbox(reply_to, "reply-to")?);
    }
    let email = match (message.text, message.html) {
        (Some(text), Some(html)) => {
            builder.multipart(MultiPart::alternative_plain_html(text, html))
        }
        (Some(text), None) => builder.header(ContentType::TEXT_PLAIN).body(text),
        (None, Some(html)) => builder.header(ContentType::TEXT_HTML).body(html),
        (None, None) => return Err("email must contain text or HTML".to_string()),
    }
    .map_err(|_| "email could not be built".to_string())?;
    Ok((email, message_id))
}

#[cfg(test)]
mod tests {
    use super::send_mail;
    use crate::bindings::braino::plugin::host::{MailMessage, MailServer};
    use std::time::Duration;

    fn server(host: &str, port: u16, security: &str) -> MailServer {
        MailServer {
            host: host.into(),
            port,
            security: security.into(),
            username: None,
            password: None,
        }
    }

    fn message() -> MailMessage {
        MailMessage {
            sender: "hello@example.com".into(),
            to: vec!["ada@example.com".into()],
            reply_to: vec![],
            subject: "Hello".into(),
            text: Some("Hi".into()),
            html: None,
        }
    }

    async fn refusal(server: MailServer, local: &[&str]) -> String {
        let local: Vec<String> = local.iter().map(|host| host.to_string()).collect();
        send_mail(server, message(), &local, Duration::from_secs(1))
            .await
            .unwrap_err()
    }

    #[tokio::test]
    async fn public_servers_need_a_mail_port() {
        assert_eq!(
            refusal(server("smtp.example.com", 8080, "tls"), &[]).await,
            "SMTP port must be 25, 465, 587 or 2525"
        );
    }

    #[tokio::test]
    async fn private_addresses_need_the_operator() {
        assert_eq!(
            refusal(server("127.0.0.1", 587, "starttls"), &[]).await,
            "SMTP server does not resolve to a public address"
        );
    }

    #[tokio::test]
    async fn plain_text_needs_a_local_server() {
        assert_eq!(
            refusal(server("smtp.example.com", 25, "none"), &[]).await,
            "unencrypted SMTP is allowed only for a server the operator lists as local"
        );
    }

    #[tokio::test]
    async fn servers_are_host_names_not_addresses_with_paths_or_ports() {
        for host in ["", "smtp.example.com:25", "user@smtp.example.com", "a/b"] {
            assert_eq!(
                refusal(server(host, 587, "starttls"), &[]).await,
                "SMTP server is invalid"
            );
        }
    }

    #[tokio::test]
    async fn security_is_one_of_three_modes() {
        assert_eq!(
            refusal(server("smtp.example.com", 587, "ssl"), &[]).await,
            "SMTP security is invalid"
        );
    }
}
