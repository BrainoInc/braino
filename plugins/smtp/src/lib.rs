#![no_std]

extern crate alloc;

use alloc::{
    alloc::{alloc, handle_alloc_error, realloc, Layout},
    format,
    string::{String, ToString},
    vec::Vec,
};
use serde::{Deserialize, Serialize};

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

use braino::plugin::host::{configuration, secret, send_mail, MailMessage, MailServer};
use exports::braino::plugin::handler::Guest;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmailInput {
    to: Vec<String>,
    subject: String,
    text: Option<String>,
    html: Option<String>,
    reply_to: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EmailOutput {
    external_id: String,
}

fn optional_configuration(name: &str) -> Option<String> {
    configuration(name)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn required_configuration(name: &str) -> Result<String, String> {
    optional_configuration(name).ok_or_else(|| format!("plugin configuration {name} is missing"))
}

fn server() -> Result<MailServer, String> {
    let port = required_configuration("port")?
        .parse::<u16>()
        .ok()
        .filter(|port| *port > 0)
        .ok_or_else(|| "plugin configuration port is invalid".to_string())?;
    let security = required_configuration("security")?;
    if !matches!(security.as_str(), "starttls" | "tls" | "none") {
        return Err("plugin configuration security is invalid".to_string());
    }
    // A relay that trusts the sending address needs no login.
    let password = secret("password").ok().filter(|value| !value.is_empty());
    Ok(MailServer {
        host: required_configuration("host")?,
        port,
        security,
        username: optional_configuration("username"),
        password,
    })
}

fn send(input: EmailInput) -> Result<String, String> {
    if input.to.is_empty()
        || input.to.iter().any(|recipient| recipient.trim().is_empty())
        || input.subject.trim().is_empty()
        || (input.text.as_deref().is_none_or(str::is_empty)
            && input.html.as_deref().is_none_or(str::is_empty))
    {
        return Err("email input is invalid".to_string());
    }
    let message_id = send_mail(
        &server()?,
        &MailMessage {
            sender: required_configuration("sender")?,
            to: input.to,
            reply_to: input.reply_to.unwrap_or_default(),
            subject: input.subject,
            text: input.text.filter(|text| !text.is_empty()),
            html: input.html.filter(|html| !html.is_empty()),
        },
    )?;
    serde_json::to_string(&EmailOutput {
        external_id: message_id,
    })
    .map_err(|_| "email response could not be encoded".to_string())
}

struct SmtpPlugin;

impl Guest for SmtpPlugin {
    fn invoke(capability: String, input_json: String) -> Result<String, String> {
        if capability != "email.send" {
            return Err("unsupported capability".to_string());
        }
        send(serde_json::from_str(&input_json).map_err(|_| "email input is invalid".to_string())?)
    }
}

export!(SmtpPlugin);
