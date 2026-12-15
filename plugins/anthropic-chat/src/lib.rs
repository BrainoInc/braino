#![no_std]

extern crate alloc;

use alloc::{
    alloc::{alloc, handle_alloc_error, realloc, Layout},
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

#[derive(Deserialize)]
struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatInput {
    messages: Vec<ChatMessage>,
    response_schema: Option<serde_json::Value>,
}

#[derive(Serialize)]
struct AnthropicMessage {
    role: String,
    content: String,
}

#[derive(Serialize)]
struct AnthropicOutputFormat<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    schema: &'a serde_json::Value,
}

#[derive(Serialize)]
struct AnthropicOutputConfig<'a> {
    effort: &'static str,
    format: AnthropicOutputFormat<'a>,
}

#[derive(Serialize)]
struct AnthropicRequest<'a> {
    model: &'a str,
    max_tokens: usize,
    messages: &'a [AnthropicMessage],
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_config: Option<AnthropicOutputConfig<'a>>,
}

#[derive(Deserialize)]
struct AnthropicContent {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

#[derive(Deserialize)]
struct AnthropicResponse {
    model: String,
    content: Vec<AnthropicContent>,
}

#[derive(Serialize)]
struct ChatOutput {
    content: String,
    model: String,
}

/// When Braino hosts this instance, Braino's gateway holds the provider key:
/// the plugin is configured with the gateway's address and the instance's id,
/// and its `api_key` secret is the instance's gateway secret, which signs each
/// request instead of travelling with it.
fn hosted_gateway() -> Option<(String, String)> {
    let gateway = braino::plugin::host::configuration("gateway_url")
        .filter(|value| !value.trim().is_empty())?;
    let instance = braino::plugin::host::configuration("instance_id")
        .filter(|value| !value.trim().is_empty())?;
    Some((gateway.trim_end_matches('/').to_string(), instance))
}

fn gateway_signature(secret: &str, body: &[u8]) -> Result<String, String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
        .map_err(|_| "gateway credential is invalid".to_string())?;
    mac.update(body);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let digest = mac.finalize().into_bytes();
    let mut encoded = String::with_capacity(3 + digest.len() * 2);
    encoded.push_str("v0=");
    for byte in digest {
        encoded.push(char::from(HEX[(byte >> 4) as usize]));
        encoded.push(char::from(HEX[(byte & 0x0f) as usize]));
    }
    Ok(encoded)
}

struct AnthropicChatPlugin;

impl Guest for AnthropicChatPlugin {
    fn invoke(capability: String, input_json: String) -> Result<String, String> {
        if capability != "chat.complete" {
            return Err("unsupported capability".to_string());
        }
        let input: ChatInput =
            serde_json::from_str(&input_json).map_err(|_| "chat input is invalid".to_string())?;
        if input.messages.is_empty()
            || input.messages.iter().any(|message| {
                !matches!(
                    message.role.as_str(),
                    "system" | "user" | "assistant" | "tool"
                ) || message.content.trim().is_empty()
            })
        {
            return Err("chat messages are invalid".to_string());
        }

        let model = braino::plugin::host::configuration("model")
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "claude-sonnet-4-6".to_string());
        let api_key = braino::plugin::host::secret("api_key")?;
        let ChatInput {
            messages: input_messages,
            response_schema,
        } = input;
        let system = input_messages
            .iter()
            .filter(|message| message.role == "system")
            .map(|message| message.content.as_str())
            .collect::<Vec<_>>()
            .join("\n\n");
        let messages = input_messages
            .into_iter()
            .filter(|message| message.role != "system")
            .map(|message| AnthropicMessage {
                role: if message.role == "assistant" {
                    "assistant".to_string()
                } else {
                    "user".to_string()
                },
                content: message.content,
            })
            .collect::<Vec<_>>();
        if messages.is_empty() {
            return Err("chat messages are invalid".to_string());
        }
        let output_config = response_schema
            .as_ref()
            .map(|schema| AnthropicOutputConfig {
                effort: "medium",
                format: AnthropicOutputFormat {
                    kind: "json_schema",
                    schema,
                },
            });
        let body = serde_json::to_vec(&AnthropicRequest {
            model: &model,
            max_tokens: 4096,
            messages: &messages,
            system: if system.is_empty() {
                None
            } else {
                Some(system)
            },
            output_config,
        })
        .map_err(|_| "chat request could not be encoded".to_string())?;
        let (url, credential) = match hosted_gateway() {
            Some((gateway, instance)) => (
                format!("{gateway}/v1/hosted/{instance}/anthropic/messages"),
                (
                    "x-braino-gateway-signature".to_string(),
                    gateway_signature(&api_key, &body)?,
                ),
            ),
            None => (
                "https://api.anthropic.com/v1/messages".to_string(),
                ("x-api-key".to_string(), api_key),
            ),
        };
        let response = braino::plugin::host::request(&braino::plugin::host::HttpRequest {
            method: "POST".to_string(),
            url,
            headers: alloc::vec![
                ("content-type".to_string(), "application/json".to_string()),
                credential,
                ("anthropic-version".to_string(), "2023-06-01".to_string()),
            ],
            body,
        })?;
        if !(200..300).contains(&response.status) {
            return Err(format!(
                "Anthropic chat request failed ({})",
                response.status
            ));
        }
        let result: AnthropicResponse = serde_json::from_slice(&response.body)
            .map_err(|_| "Anthropic chat response is invalid".to_string())?;
        let content = result
            .content
            .into_iter()
            .filter(|block| block.kind == "text")
            .filter_map(|block| block.text)
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
        if content.is_empty() {
            return Err("Anthropic returned an empty chat response".to_string());
        }
        serde_json::to_string(&ChatOutput {
            content,
            model: format!("anthropic:{}", result.model),
        })
        .map_err(|_| "chat response could not be encoded".to_string())
    }
}

export!(AnthropicChatPlugin);
