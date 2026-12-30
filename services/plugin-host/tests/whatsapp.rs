//! Señor Braino for WhatsApp speaks only to Braino's plugin gateway: it signs
//! what it sends and takes events only from a signed gateway delivery.

use braino_plugin_host::{Invocation, PluginHost, PluginHostConfig};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, path::PathBuf};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    task::JoinHandle,
};

const SECRET: &str = "instance-gateway-secret";
const INSTALLATION: &str = "gateway_installation_1";

fn plugin(directory: &str, file: &str) -> Vec<u8> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../../plugins/{directory}/target/wasm32-wasip2/release/{file}"
    ));
    fs::read(path).unwrap_or_else(|_| {
        panic!("build plugins/{directory} for wasm32-wasip2 before running tests")
    })
}

struct Received {
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

/// A gateway that answers one request with `reply` and returns what it got.
async fn gateway(reply: &'static str) -> (u16, JoinHandle<Received>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 8192];
        let header_end = loop {
            let read = socket.read(&mut chunk).await.unwrap();
            buffer.extend_from_slice(&chunk[..read]);
            if let Some(index) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let head = String::from_utf8(buffer[..header_end].to_vec()).unwrap();
        let mut lines = head.split("\r\n");
        let path = lines.next().unwrap().split(' ').nth(1).unwrap().to_string();
        let headers: HashMap<String, String> = lines
            .filter_map(|line| line.split_once(": "))
            .map(|(name, value)| (name.to_ascii_lowercase(), value.to_string()))
            .collect();
        let length: usize = headers["content-length"].parse().unwrap();
        while buffer.len() < header_end + length {
            let read = socket.read(&mut chunk).await.unwrap();
            buffer.extend_from_slice(&chunk[..read]);
        }
        let body = buffer[header_end..header_end + length].to_vec();
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
            reply.len()
        );
        socket.write_all(response.as_bytes()).await.unwrap();
        Received {
            path,
            headers,
            body,
        }
    });
    (port, server)
}

fn invocation(component: &[u8], capability: &str, input_json: &str, port: u16) -> Invocation {
    Invocation {
        workspace_id: "workspace_test".into(),
        installation_id: "plugin_installation_test".into(),
        plugin_id: "braino.whatsapp".into(),
        plugin_version: "0.1.0".into(),
        artifact_digest: format!("sha256:{:x}", Sha256::digest(component)),
        component: component.to_vec(),
        capability: capability.into(),
        input_json: input_json.into(),
        configuration: HashMap::from([
            ("gateway_url".into(), format!("http://127.0.0.1:{port}/")),
            ("installation_id".into(), INSTALLATION.into()),
        ]),
        secrets: HashMap::from([("gateway_secret".into(), SECRET.into())]),
        network_hosts: vec![format!("127.0.0.1:{port}")],
        smtp: false,
    }
}

fn host(port: u16) -> PluginHost {
    PluginHost::new(PluginHostConfig {
        local_network_hosts: vec![format!("127.0.0.1:{port}")],
        ..PluginHostConfig::for_tests()
    })
    .unwrap()
}

#[tokio::test]
async fn the_whatsapp_plugin_sends_a_group_message_through_the_gateway() {
    let component = plugin("whatsapp", "braino_whatsapp.wasm");
    let (port, server) = gateway(r#"{"externalId":"wamid.1"}"#).await;
    let result = host(port)
        .invoke(invocation(
            &component,
            "team_chat.send",
            r#"{"target":{"kind":"channel","id":"group-1"},"text":"Hello.","blocks":[{"type":"divider"}]}"#,
            port,
        ))
        .await
        .unwrap();
    let received = server.await.unwrap();
    assert_eq!(
        received.path,
        format!("/v1/installations/{INSTALLATION}/send")
    );
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(&received.body);
    assert_eq!(
        received.headers["x-braino-gateway-signature"],
        format!("v0={:x}", mac.finalize().into_bytes())
    );
    let sent: serde_json::Value = serde_json::from_slice(&received.body).unwrap();
    assert_eq!(
        sent,
        serde_json::json!({ "target": { "kind": "channel", "id": "group-1" }, "text": "Hello." })
    );
    let output: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    assert_eq!(output, serde_json::json!({ "externalId": "wamid.1" }));
}

#[tokio::test]
async fn the_whatsapp_plugin_keeps_the_thread_of_a_reply() {
    let component = plugin("whatsapp", "braino_whatsapp.wasm");
    let (port, server) = gateway(r#"{"externalId":"wamid.2"}"#).await;
    host(port)
        .invoke(invocation(
            &component,
            "team_chat.send",
            r#"{"target":{"kind":"channel","id":"group-1"},"text":"Hello.","threadId":"wamid.0"}"#,
            port,
        ))
        .await
        .unwrap();
    let sent: serde_json::Value = serde_json::from_slice(&server.await.unwrap().body).unwrap();
    assert_eq!(sent["threadId"], "wamid.0");
}

#[tokio::test]
async fn the_whatsapp_plugin_refuses_a_direct_message_and_connecting() {
    let component = plugin("whatsapp", "braino_whatsapp.wasm");
    let direct = host(1)
        .invoke(invocation(
            &component,
            "team_chat.send",
            r#"{"target":{"kind":"user","id":"u1"},"text":"Hello."}"#,
            1,
        ))
        .await;
    assert!(format!("{:?}", direct.err().unwrap()).contains("team chat target is invalid"));
    let connect = host(1)
        .invoke(invocation(&component, "team_chat.connect", "{}", 1))
        .await;
    assert!(format!("{:?}", connect.err().unwrap()).contains("unsupported capability"));
}

#[tokio::test]
async fn the_whatsapp_plugin_accepts_only_a_signed_gateway_delivery() {
    let component = plugin("whatsapp", "braino_whatsapp.wasm");
    let body = r#"{"events":[{"id":"e1","occurredAt":"2026-12-24T00:00:00Z","kind":"team_chat.message","data":{"text":"hi"}}]}"#;
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(format!("v0:1000:{body}").as_bytes());
    let signature = format!("v0={:x}", mac.finalize().into_bytes());
    let input = |signature: &str| {
        serde_json::json!({
            "body": body,
            "receivedAt": 1010,
            "headers": {
                "x-braino-gateway-installation": INSTALLATION,
                "x-braino-gateway-timestamp": "1000",
                "x-braino-gateway-signature": signature,
            },
        })
        .to_string()
    };
    let result = host(1)
        .invoke(invocation(
            &component,
            "event.receive",
            &input(&signature),
            1,
        ))
        .await
        .unwrap();
    let events: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    assert_eq!(events[0]["id"], "e1");
    assert_eq!(events[0]["kind"], "team_chat.message");
    let forged = host(1)
        .invoke(invocation(
            &component,
            "event.receive",
            &input(&format!("v0={}", "00".repeat(32))),
            1,
        ))
        .await;
    assert!(format!("{:?}", forged.err().unwrap()).contains("gateway signature is invalid"));
}
