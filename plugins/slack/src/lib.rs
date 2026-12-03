#![no_std]

extern crate alloc;

use alloc::{
    alloc::{alloc, handle_alloc_error, realloc, Layout},
    collections::BTreeMap,
    format,
    string::{String, ToString},
    vec::Vec,
};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

#[global_allocator]
static ALLOCATOR: dlmalloc::GlobalDlmalloc = dlmalloc::GlobalDlmalloc;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

#[unsafe(no_mangle)]
unsafe extern "C" fn memcmp(
    left: *const core::ffi::c_void,
    right: *const core::ffi::c_void,
    length: usize,
) -> i32 {
    let left = left.cast::<u8>();
    let right = right.cast::<u8>();
    for index in 0..length {
        let difference = i32::from(*left.add(index)) - i32::from(*right.add(index));
        if difference != 0 {
            return difference;
        }
    }
    0
}

#[unsafe(export_name = "cabi_realloc")]
unsafe extern "C" fn component_realloc(
    old_ptr: *mut u8,
    old_len: usize,
    align: usize,
    new_len: usize,
) -> *mut u8 {
    let layout = Layout::from_size_align_unchecked(old_len, align);
    let pointer = if old_len == 0 {
        alloc(Layout::from_size_align_unchecked(new_len, align))
    } else {
        realloc(old_ptr, layout, new_len)
    };
    if pointer.is_null() {
        handle_alloc_error(Layout::from_size_align_unchecked(new_len, align));
    }
    pointer
}

wit_bindgen::generate!({ world: "plugin", path: "../../packages/plugin-runtime/wit" });

use exports::braino::plugin::handler::Guest;

const SIGNATURE_TOLERANCE_SECONDS: i64 = 5 * 60;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EventInput {
    body: String,
    headers: BTreeMap<String, String>,
    received_at: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendInput {
    target: SendTarget,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    thread_id: Option<String>,
    #[serde(default)]
    blocks: Vec<SendBlock>,
}

#[derive(Deserialize)]
struct SendTarget {
    kind: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum SendBlock {
    Header { text: String },
    Context { text: String, format: String },
    Section { text: String, format: String },
    Divider,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectInput {
    #[serde(default)]
    introduction_channel: Option<String>,
}

#[derive(Deserialize)]
struct SlackChannel {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct SlackCursor {
    #[serde(default)]
    next_cursor: String,
}

#[derive(Deserialize)]
struct SlackChannelPage {
    #[serde(default)]
    channels: Vec<SlackChannel>,
    response_metadata: Option<SlackCursor>,
}

#[derive(Deserialize)]
struct SlackChannelResponse {
    channel: SlackChannel,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectOutput {
    external_workspace_id: String,
    workspace_name: String,
    bot_user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    installer_user_id: Option<String>,
    channels: Vec<ChannelOutput>,
}

#[derive(Deserialize, Serialize)]
struct ChannelOutput {
    id: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginEvent {
    id: String,
    occurred_at: String,
    kind: String,
    data: serde_json::Value,
}

#[derive(Deserialize)]
struct GatewayEvents {
    events: Vec<PluginEvent>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SendOutput {
    external_id: String,
}

fn configuration(name: &str) -> Result<String, String> {
    braino::plugin::host::configuration(name)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("plugin configuration {name} is missing"))
}

fn gateway_request(path: &str, body: Vec<u8>) -> Result<Vec<u8>, String> {
    let gateway = configuration("gateway_url")?;
    let installation = configuration("installation_id")?;
    let secret = braino::plugin::host::secret("gateway_secret")?;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .map_err(|_| "gateway credential is invalid".to_string())?;
    mac.update(&body);
    let signature = encode_hex(&mac.finalize().into_bytes());
    let response = braino::plugin::host::request(&braino::plugin::host::HttpRequest {
        method: "POST".to_string(),
        url: format!(
            "{}/v1/installations/{installation}/{path}",
            gateway.trim_end_matches('/')
        ),
        headers: alloc::vec![
            ("content-type".to_string(), "application/json".to_string()),
            (
                "x-braino-gateway-signature".to_string(),
                format!("v0={signature}")
            )
        ],
        body,
    })?;
    if !(200..300).contains(&response.status) {
        return Err(format!(
            "Braino plugin gateway rejected the request ({})",
            response.status
        ));
    }
    Ok(response.body)
}

/** One Slack Web API call through the gateway, which holds the token. */
fn slack_request(method: &str, body: serde_json::Value) -> Result<Vec<u8>, String> {
    let request = serde_json::to_vec(&serde_json::json!({
        "action": "request",
        "method": method,
        "body": body,
    }))
    .map_err(|_| "Slack request could not be encoded".to_string())?;
    gateway_request("slack", request)
}

/** The team's public channel named `name`, created when it has none, and
 * joined so Señor Braino can speak there unasked. */
fn own_channel(name: &str) -> Result<ChannelOutput, String> {
    let mut cursor = String::new();
    let found = loop {
        let body = if cursor.is_empty() {
            serde_json::json!({ "types": "public_channel", "exclude_archived": true, "limit": 1000 })
        } else {
            serde_json::json!({
                "types": "public_channel",
                "exclude_archived": true,
                "limit": 1000,
                "cursor": cursor,
            })
        };
        let page: SlackChannelPage =
            serde_json::from_slice(&slack_request("conversations.list", body)?)
                .map_err(|_| "Slack channel list is invalid".to_string())?;
        if let Some(channel) = page.channels.into_iter().find(|c| c.name == name) {
            break Some(channel);
        }
        cursor = page
            .response_metadata
            .map(|metadata| metadata.next_cursor)
            .unwrap_or_default();
        if cursor.is_empty() {
            break None;
        }
    };
    let channel = match found {
        Some(channel) => channel,
        None => {
            let body = serde_json::json!({ "name": name });
            let created: SlackChannelResponse =
                serde_json::from_slice(&slack_request("conversations.create", body)?)
                    .map_err(|_| "Slack channel creation response is invalid".to_string())?;
            created.channel
        }
    };
    slack_request(
        "conversations.join",
        serde_json::json!({ "channel": channel.id }),
    )?;
    Ok(ChannelOutput {
        id: channel.id,
        name: channel.name,
    })
}

fn connect(input: ConnectInput) -> Result<String, String> {
    let mut response: ConnectOutput =
        serde_json::from_slice(&gateway_request("connect", b"{}".to_vec())?)
            .map_err(|_| "gateway connection response is invalid".to_string())?;
    if let Some(name) = input.introduction_channel {
        response.channels = alloc::vec![own_channel(&name)?];
    }
    serde_json::to_string(&response)
        .map_err(|_| "gateway connection could not be encoded".to_string())
}

fn verify_delivery(input: &EventInput) -> Result<(), String> {
    let installation = configuration("installation_id")?;
    if input.headers.get("x-braino-gateway-installation") != Some(&installation) {
        return Err("gateway installation does not match".to_string());
    }
    let timestamp = input
        .headers
        .get("x-braino-gateway-timestamp")
        .ok_or_else(|| "gateway timestamp is missing".to_string())?;
    let timestamp_number = timestamp
        .parse::<i64>()
        .map_err(|_| "gateway timestamp is invalid".to_string())?;
    if (input.received_at - timestamp_number).abs() > SIGNATURE_TOLERANCE_SECONDS {
        return Err("gateway timestamp is stale".to_string());
    }
    let supplied = input
        .headers
        .get("x-braino-gateway-signature")
        .and_then(|value| value.strip_prefix("v0="))
        .and_then(decode_hex)
        .ok_or_else(|| "gateway signature is invalid".to_string())?;
    let secret = braino::plugin::host::secret("gateway_secret")?;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .map_err(|_| "gateway credential is invalid".to_string())?;
    mac.update(format!("v0:{timestamp}:{}", input.body).as_bytes());
    mac.verify_slice(&supplied)
        .map_err(|_| "gateway signature is invalid".to_string())
}

fn receive(input: EventInput) -> Result<String, String> {
    verify_delivery(&input)?;
    let envelope: GatewayEvents = serde_json::from_str(&input.body)
        .map_err(|_| "gateway event body is invalid".to_string())?;
    serde_json::to_string(&envelope.events)
        .map_err(|_| "gateway events could not be encoded".to_string())
}

fn slack_text(value: &str) -> String {
    let mut escaped = String::new();
    for character in value.chars() {
        match character {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            _ => escaped.push(character),
        }
    }
    escaped
}

/** Translate the contract's small CommonMark subset to Slack mrkdwn. Braino
 * emits links and bold text; everything else remains literal, escaped text. */
fn slack_markdown(value: &str) -> String {
    let mut rendered = String::new();
    let mut rest = value;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("**") {
            rendered.push('*');
            rest = after;
            continue;
        }
        if let Some(after_open) = rest.strip_prefix('[') {
            if let Some(label_end) = after_open.find("](") {
                let after_label = &after_open[label_end + 2..];
                if let Some(url_end) = after_label.find(')') {
                    let label = &after_open[..label_end];
                    let url = &after_label[..url_end];
                    rendered.push('<');
                    rendered.push_str(
                        &url.replace('|', "%7C")
                            .replace('<', "%3C")
                            .replace('>', "%3E"),
                    );
                    rendered.push('|');
                    rendered.push_str(&slack_text(label));
                    rendered.push('>');
                    rest = &after_label[url_end + 1..];
                    continue;
                }
            }
        }
        let character = rest.chars().next().expect("non-empty text has a character");
        match character {
            '&' => rendered.push_str("&amp;"),
            '<' => rendered.push_str("&lt;"),
            '>' => rendered.push_str("&gt;"),
            _ => rendered.push(character),
        }
        rest = &rest[character.len_utf8()..];
    }
    rendered
}

fn formatted_text(text: &str, format: &str) -> Result<serde_json::Value, String> {
    match format {
        "plain" => Ok(serde_json::json!({ "type": "plain_text", "text": text })),
        "markdown" => Ok(serde_json::json!({
            "type": "mrkdwn",
            "text": slack_markdown(text),
        })),
        _ => Err("team chat block format is invalid".to_string()),
    }
}

fn slack_blocks(blocks: &[SendBlock]) -> Result<Vec<serde_json::Value>, String> {
    blocks
        .iter()
        .map(|block| match block {
            SendBlock::Header { text } => Ok(serde_json::json!({
                "type": "header",
                "text": { "type": "plain_text", "text": text },
            })),
            SendBlock::Context { text, format } => Ok(serde_json::json!({
                "type": "context",
                "elements": [formatted_text(text, format)?],
            })),
            SendBlock::Section { text, format } => Ok(serde_json::json!({
                "type": "section",
                "text": formatted_text(text, format)?,
            })),
            SendBlock::Divider => Ok(serde_json::json!({ "type": "divider" })),
        })
        .collect()
}

fn send(input: SendInput) -> Result<String, String> {
    if input.target.kind != "channel" && input.target.kind != "user" {
        return Err("team chat target is invalid".to_string());
    }
    if input.target.id.trim().is_empty() || input.text.trim().is_empty() {
        return Err("team chat message is invalid".to_string());
    }
    let body = serde_json::to_vec(&serde_json::json!({
        "target": { "kind": input.target.kind, "id": input.target.id },
        "text": input.text,
        "threadId": input.thread_id,
        "blocks": slack_blocks(&input.blocks)?,
    }))
    .map_err(|_| "team chat message could not be encoded".to_string())?;
    let response: SendOutput = serde_json::from_slice(&gateway_request("send", body)?)
        .map_err(|_| "gateway send response is invalid".to_string())?;
    serde_json::to_string(&response)
        .map_err(|_| "gateway send response could not be encoded".to_string())
}

fn encode_hex(value: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(value.len() * 2);
    for byte in value {
        encoded.push(char::from(HEX[(byte >> 4) as usize]));
        encoded.push(char::from(HEX[(byte & 0x0f) as usize]));
    }
    encoded
}

fn decode_hex(value: &str) -> Option<Vec<u8>> {
    if value.len() % 2 != 0 {
        return None;
    }
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| Some((hex_digit(pair[0])? << 4) | hex_digit(pair[1])?))
        .collect()
}

fn hex_digit(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

struct SlackPlugin;

impl Guest for SlackPlugin {
    fn invoke(capability: String, input_json: String) -> Result<String, String> {
        match capability.as_str() {
            "team_chat.connect" => connect(
                serde_json::from_str(&input_json)
                    .map_err(|_| "team chat connect input is invalid".to_string())?,
            ),
            "event.receive" => receive(
                serde_json::from_str(&input_json)
                    .map_err(|_| "event input is invalid".to_string())?,
            ),
            "team_chat.send" => send(
                serde_json::from_str(&input_json)
                    .map_err(|_| "team chat send input is invalid".to_string())?,
            ),
            _ => Err("unsupported capability".to_string()),
        }
    }
}

export!(SlackPlugin);
