#![no_std]

extern crate alloc;

use alloc::{
    alloc::{alloc, handle_alloc_error, realloc, Layout},
    format,
    string::{String, ToString},
    vec::Vec,
};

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

use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Input {
    cursor: Option<String>,
}

fn request(path: &str, token: &str, body: Option<Value>) -> Result<Value, String> {
    let response = braino::plugin::host::request(&braino::plugin::host::HttpRequest {
        method: if body.is_some() { "POST" } else { "GET" }.into(),
        url: format!("https://api.notion.com/v1/{path}"),
        headers: alloc::vec![
            ("Authorization".into(), format!("Bearer {token}")),
            ("Notion-Version".into(), "2026-03-11".into()),
            ("Content-Type".into(), "application/json".into()),
        ],
        body: body.map(|v| v.to_string().into_bytes()).unwrap_or_default(),
    })?;
    if !(200..300).contains(&response.status) {
        return Err(format!("Notion returned HTTP {}.", response.status));
    }
    serde_json::from_slice(&response.body).map_err(|_| "Invalid Notion response.".into())
}

fn text<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value[field]
        .as_str()
        .ok_or_else(|| format!("Missing Notion field: {field}"))
}

fn pull(input: Input) -> Result<String, String> {
    let token = braino::plugin::host::secret("token")?;
    let mut search = json!({"page_size": 3,"filter":{"property":"object","value":"page"}});
    if let Some(cursor) = input.cursor {
        search["start_cursor"] = json!(cursor);
    }
    let list = request("search", &token, Some(search))?;
    let mut documents = Vec::new();
    for page in list["results"]
        .as_array()
        .ok_or("Invalid Notion search results.")?
    {
        if page["in_trash"] == true || page["archived"] == true {
            continue;
        }
        let id = text(page, "id")?;
        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
            return Err("Invalid Notion page ID.".into());
        }
        let title = page["properties"]
            .as_object()
            .and_then(|props| props.values().find_map(|p| p["title"].as_array()))
            .map(|spans| {
                spans
                    .iter()
                    .filter_map(|s| s["plain_text"].as_str())
                    .collect::<String>()
            })
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Untitled page".into());
        let body = request(
            &format!("pages/{id}/markdown?markdown_version=v2"),
            &token,
            None,
        )?;
        let markdown = text(&body, "markdown")?;
        documents.push(json!({
            "externalId":id, "title":title, "content":if markdown.trim().is_empty(){&title}else{markdown},
            "url":text(page,"url")?, "updatedAt":text(page,"last_edited_time")?,
            "createdAt":text(page,"created_time")?,
            "metadata":{"truncated":body["truncated"],"unknown_block_ids":body["unknown_block_ids"]},
        }));
    }
    let next = if list["has_more"]
        .as_bool()
        .ok_or("Missing Notion pagination state.")?
    {
        Some(text(&list, "next_cursor")?)
    } else {
        None
    };
    Ok(json!({"documents":documents, "nextCursor":next}).to_string())
}

struct Notion;
impl Guest for Notion {
    fn invoke(capability: String, input_json: String) -> Result<String, String> {
        if capability != "source.pull" {
            return Err("Unsupported capability.".into());
        }
        pull(serde_json::from_str(&input_json).map_err(|_| "Invalid source.pull input.")?)
    }
}
export!(Notion);
