use braino_plugin_host::{Invocation, PluginHost, PluginHostConfig};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, path::PathBuf};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    task::JoinHandle,
};

fn smtp_plugin() -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../plugins/smtp/target/wasm32-wasip2/release/braino_smtp.wasm");
    fs::read(path).expect("build plugins/smtp for wasm32-wasip2 before running tests")
}

/// A mail server that accepts one message and returns everything the client said.
async fn mail_server() -> (u16, JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let (reader, mut writer) = socket.into_split();
        let mut lines = BufReader::new(reader).lines();
        let mut transcript = String::new();
        let mut in_data = false;
        writer.write_all(b"220 mail.test ESMTP\r\n").await.unwrap();
        while let Some(line) = lines.next_line().await.unwrap() {
            transcript.push_str(&line);
            transcript.push('\n');
            let reply: &[u8] = if in_data {
                if line != "." {
                    continue;
                }
                in_data = false;
                b"250 2.0.0 Ok: queued\r\n"
            } else if line.starts_with("EHLO") {
                b"250-mail.test\r\n250 AUTH PLAIN LOGIN\r\n"
            } else if line.starts_with("AUTH") {
                b"235 2.7.0 Authentication successful\r\n"
            } else if line == "DATA" {
                in_data = true;
                b"354 End data with <CR><LF>.<CR><LF>\r\n"
            } else if line == "QUIT" {
                writer.write_all(b"221 2.0.0 Bye\r\n").await.unwrap();
                break;
            } else {
                b"250 2.1.0 Ok\r\n"
            };
            writer.write_all(reply).await.unwrap();
        }
        transcript
    });
    (port, server)
}

fn invocation(component: &[u8], port: u16, smtp: bool) -> Invocation {
    Invocation {
        workspace_id: "workspace_test".into(),
        installation_id: "plugin_installation_test".into(),
        plugin_id: "braino.smtp".into(),
        plugin_version: "0.1.0".into(),
        artifact_digest: format!("sha256:{:x}", Sha256::digest(component)),
        component: component.to_vec(),
        capability: "email.send".into(),
        input_json: r#"{"to":["ada@example.com"],"subject":"Hello from Braino","text":"It works.","replyTo":["team@example.com"]}"#.into(),
        configuration: HashMap::from([
            ("sender".into(), "Braino <hello@example.com>".into()),
            ("host".into(), "127.0.0.1".into()),
            ("port".into(), port.to_string()),
            ("security".into(), "none".into()),
            ("username".into(), "hello@example.com".into()),
        ]),
        secrets: HashMap::from([("password".into(), "app-password".into())]),
        network_hosts: vec![],
        smtp,
    }
}

fn host_with_local_server(port: u16) -> PluginHost {
    PluginHost::new(PluginHostConfig {
        local_network_hosts: vec![format!("127.0.0.1:{port}")],
        ..PluginHostConfig::for_tests()
    })
    .unwrap()
}

#[tokio::test]
async fn the_smtp_plugin_sends_through_the_configured_server() {
    let component = smtp_plugin();
    let (port, server) = mail_server().await;

    let result = host_with_local_server(port)
        .invoke(invocation(&component, port, true))
        .await
        .unwrap();
    let transcript = server.await.unwrap();

    let output: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    let external_id = output["externalId"].as_str().unwrap();
    assert!(external_id.starts_with('<') && external_id.ends_with("@example.com>"));
    assert!(transcript.contains("AUTH PLAIN"));
    assert!(transcript.contains("MAIL FROM:<hello@example.com>"));
    assert!(transcript.contains("RCPT TO:<ada@example.com>"));
    assert!(transcript.contains("Subject: Hello from Braino"));
    assert!(transcript.contains("Reply-To: team@example.com"));
    assert!(transcript.contains(&format!("Message-ID: {external_id}")));
    assert!(transcript.contains("It works."));
}

#[tokio::test]
async fn a_plugin_without_the_smtp_permission_cannot_send_mail() {
    let component = smtp_plugin();
    let (port, _server) = mail_server().await;

    let error = host_with_local_server(port)
        .invoke(invocation(&component, port, false))
        .await
        .unwrap_err();

    assert_eq!(error.code(), "plugin_error");
    assert_eq!(
        error.message(),
        "this plugin is not approved to send mail over SMTP"
    );
}

#[tokio::test]
async fn unencrypted_mail_needs_a_server_the_operator_lists_as_local() {
    let component = smtp_plugin();
    let (port, _server) = mail_server().await;
    let host = PluginHost::new(PluginHostConfig::for_tests()).unwrap();

    let error = host
        .invoke(invocation(&component, port, true))
        .await
        .unwrap_err();

    assert_eq!(error.code(), "plugin_error");
    assert_eq!(
        error.message(),
        "unencrypted SMTP is allowed only for a server the operator lists as local"
    );
}
