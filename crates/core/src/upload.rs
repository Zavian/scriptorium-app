//! Uploading pictures and models to upload.zaes.dev. The key stays in this process: a page
//! gets a link back. A file with the same folder and name replaces the one that is there. The key is read each time and is never logged.

use crate::{exports, names, Reply};
use serde_json::{json, Value};
use std::path::Path;

const URL: &str = "https://upload.zaes.dev/upload";

/// A build for testing can be pointed at a copy of the service on this PC. The real app cannot,
/// because the key goes along.
fn url() -> String {
    if cfg!(debug_assertions) { std::env::var("SCRIPTORIUM_ZAES").unwrap_or_else(|_| URL.into()) } else { URL.into() }
}

/// Where a file goes on the host.
pub struct Place {
    pub folder: Option<String>,
    pub name: Option<String>,
}

pub fn key(file: &Path) -> Option<String> {
    let clean = |text: String| Some(text.trim().to_string()).filter(|text| !text.is_empty());
    std::env::var("ZAES_API_KEY").ok().and_then(clean).or_else(|| std::fs::read_to_string(file).ok().and_then(clean))
}

/// Keeps a key the user typed, or forgets it when there is none.
pub fn keep_key(file: &Path, typed: &str) -> Reply {
    let typed = typed.trim();
    if typed.len() > 500 || typed.chars().any(|one| !one.is_ascii_graphic()) {
        return Reply::error(400, "That does not look like a key");
    }
    let done = if typed.is_empty() {
        std::fs::remove_file(file).or_else(|error| if error.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(error) })
    } else {
        file.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(file, typed))
    };
    match done {
        Ok(()) => Reply::json(200, &json!({ "ok": true, "configured": key(file).is_some() })),
        Err(error) => Reply::error(500, &format!("The key could not be kept: {error}")),
    }
}

/// One picture, sent by a page.
pub fn send(key_file: &Path, bytes: &[u8], name: &str, place: &Place) -> Reply {
    if bytes.len() > exports::MAX_BYTES {
        return Reply::error(413, "PNG too large");
    }
    if !exports::looks_like_png(bytes) {
        return Reply::error(415, "Only PNG layers are uploaded.");
    }
    let file = if names::safe_file(name, names::PNG) { name } else { "layer.png" };
    match put(key_file, bytes, file, "image/png", place) {
        Ok(body) => Reply::json(200, &json!({ "ok": true, "url": body["url"], "duplicate": body["duplicate"] == true, "updated": body["updated"] == true })),
        Err((status, why)) => Reply::error(status, &why),
    }
}

/// A saved model. Gives its link.
pub fn model(key_file: &Path, bytes: &[u8], file: &str, place: &Place) -> Result<String, (u16, String)> {
    put(key_file, bytes, file, "model/gltf-binary", place).map(|body| body["url"].as_str().unwrap_or_default().to_string())
}

fn put(key_file: &Path, bytes: &[u8], file: &str, kind: &str, place: &Place) -> Result<Value, (u16, String)> {
    let key = key(key_file).ok_or((503, "There is no zaes.dev key yet".to_string()))?;
    // Long enough that it cannot turn up inside a picture by chance.
    let boundary = format!("----scriptorium{:032x}", std::time::UNIX_EPOCH.elapsed().unwrap_or_default().as_nanos());
    let mut body = Vec::with_capacity(bytes.len() + 1024);
    for (field, value) in [("folder", &place.folder), ("name", &place.name)] {
        let Some(value) = value else { continue };
        if value.chars().any(char::is_control) {
            return Err((400, "Unacceptable folder or name".into()));
        }
        body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n").bytes());
    }
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file}\"\r\nContent-Type: {kind}\r\n\r\n").bytes());
    body.extend(bytes);
    body.extend(format!("\r\n--{boundary}--\r\n").bytes());

    let sent = crate::net::agent(120).post(url()).config().http_status_as_error(false).build().header("Authorization", format!("Bearer {key}")).content_type(format!("multipart/form-data; boundary={boundary}")).send(&body[..]);
    let mut answer = match sent {
        Ok(answer) => answer,
        Err(error) => return Err((502, format!("upload.zaes.dev unreachable: {error}"))),
    };
    let status = answer.status().as_u16();
    let body: Value = answer.body_mut().read_to_vec().ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    match body["url"].as_str() {
        Some(_) if (200..300).contains(&status) => Ok(body),
        _ if status == 401 => Err((502, "upload.zaes.dev: the API key was refused".into())),
        _ => Err((502, format!("upload.zaes.dev: {}", body["error"].as_str().map_or(format!("HTTP {status}"), str::to_string)))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_kept_trimmed_and_forgotten_again() {
        let file = std::env::temp_dir().join(format!("scriptorium-key-{}", std::process::id())).join("key.txt");
        assert_eq!(keep_key(&file, "  made-up_1.2  ").status, 200);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "made-up_1.2");
        assert_eq!(keep_key(&file, "two\nlines").status, 400);
        assert_eq!(keep_key(&file, "").status, 200);
        assert!(!file.exists());
        assert_eq!(keep_key(&file, "").status, 200);
        let _ = std::fs::remove_dir(file.parent().unwrap());
    }
}
