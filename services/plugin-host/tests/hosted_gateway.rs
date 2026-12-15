//! Braino's Anthropic, Voyage and Resend plugins in an instance Braino hosts:
//! they send their provider request to Braino's gateway, signed with the
//! instance's gateway secret, and never carry a provider key.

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
const INSTANCE: &str = "hosted_0123456789abcdef0123456789abcdef";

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

fn invocation(
    component: &[u8],
    plugin_id: &str,
    capability: &str,
    input_json: &str,
    port: u16,
    mut configuration: HashMap<String, String>,
) -> Invocation {
    configuration.insert("gateway_url".into(), format!("http://127.0.0.1:{port}/"));
    configuration.insert("instance_id".into(), INSTANCE.into());
    Invocation {
        workspace_id: "workspace_test".into(),
        installation_id: "plugin_installation_test".into(),
        plugin_id: plugin_id.into(),
        plugin_version: "0.1.0".into(),
        artifact_digest: format!("sha256:{:x}", Sha256::digest(component)),
        component: component.to_vec(),
        capability: capability.into(),
        input_json: input_json.into(),
        configuration,
        secrets: HashMap::from([("api_key".into(), SECRET.into())]),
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

fn assert_signed(received: &Received, path: &str) {
    assert_eq!(received.path, format!("/v1/hosted/{INSTANCE}/{path}"));
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(&received.body);
    let expected = format!("v0={:x}", mac.finalize().into_bytes());
    assert_eq!(received.headers["x-braino-gateway-signature"], expected);
    assert!(!received.headers.contains_key("x-api-key"));
    assert!(!received.headers.contains_key("authorization"));
    assert!(!String::from_utf8_lossy(&received.body).contains(SECRET));
}

#[tokio::test]
async fn the_anthropic_plugin_asks_braino_s_gateway_when_braino_hosts_the_instance() {
    let component = plugin("anthropic-chat", "braino_anthropic_chat.wasm");
    let (port, server) =
        gateway(r#"{"model":"claude-sonnet-5-5","content":[{"type":"text","text":"Hello."}]}"#)
            .await;
    let result = host(port)
        .invoke(invocation(
            &component,
            "braino.anthropic-chat",
            "chat.complete",
            r#"{"messages":[{"role":"user","content":"Say hello."}]}"#,
            port,
            HashMap::from([("model".into(), "claude-sonnet-5-5".into())]),
        ))
        .await
        .unwrap();
    let received = server.await.unwrap();
    assert_signed(&received, "anthropic/messages");
    assert_eq!(received.headers["anthropic-version"], "2023-06-01");
    let output: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    assert_eq!(output["content"], "Hello.");
}

#[tokio::test]
async fn the_voyage_plugin_asks_braino_s_gateway_when_braino_hosts_the_instance() {
    let component = plugin("voyage-embedding", "braino_voyage_embedding.wasm");
    let (port, server) =
        gateway(r#"{"data":[{"index":0,"embedding":[0.25,0.5]}],"usage":{"total_tokens":3}}"#)
            .await;
    let result = host(port)
        .invoke(invocation(
            &component,
            "braino.voyage-embedding",
            "embedding.embed",
            r#"{"inputs":["hello"],"inputType":"query"}"#,
            port,
            HashMap::from([("model".into(), "voyage-4".into())]),
        ))
        .await
        .unwrap();
    let received = server.await.unwrap();
    assert_signed(&received, "voyage/embeddings");
    let output: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    assert_eq!(output["model"], "voyage:voyage-4");
    assert_eq!(output["dimensions"], 2);
}

#[tokio::test]
async fn the_resend_plugin_asks_braino_s_gateway_when_braino_hosts_the_instance() {
    let component = plugin("resend", "braino_resend.wasm");
    let (port, server) = gateway(r#"{"id":"email-1"}"#).await;
    let result = host(port)
        .invoke(invocation(
            &component,
            "braino.resend",
            "email.send",
            r#"{"to":["ada@example.com"],"subject":"Reset your password","text":"Open the link."}"#,
            port,
            HashMap::from([(
                "sender".into(),
                "Bunny Studio on Braino <bunny-studio@notify.braino.dev>".into(),
            )]),
        ))
        .await
        .unwrap();
    let received = server.await.unwrap();
    assert_signed(&received, "resend/emails");
    let output: serde_json::Value = serde_json::from_str(&result.output_json).unwrap();
    assert_eq!(output["externalId"], "email-1");
}
