//! Uploading a layer to upload.zaes.dev. The key stays in this process: a page sends the
//! picture and gets a link back. The key is read each time and is never logged.

use crate::{exports, names, Reply};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

const URL: &str = "https://upload.zaes.dev/upload";

pub fn key(file: &Path) -> Option<String> {
    let clean = |text: String| Some(text.trim().to_string()).filter(|text| !text.is_empty());
    std::env::var("ZAES_API_KEY").ok().and_then(clean).or_else(|| std::fs::read_to_string(file).ok().and_then(clean))
}

pub fn send(key_file: &Path, bytes: &[u8], name: &str, folder: Option<&str>, target: Option<&str>) -> Reply {
    let Some(key) = key(key_file) else {
        return Reply::error(503, "No zaes.dev API key configured (ZAES_API_KEY or .secrets/zaes-api-key.txt).");
    };
    if bytes.len() > exports::MAX_BYTES {
        return Reply::error(413, "PNG too large");
    }
    if !exports::looks_like_png(bytes) {
        return Reply::error(415, "Only PNG layers are uploaded.");
    }
    let file = if names::safe_file(name, names::PNG) { name } else { "layer.png" };
    // Long enough that it cannot turn up inside a picture by chance.
    let boundary = format!("----scriptorium{:032x}", std::time::UNIX_EPOCH.elapsed().unwrap_or_default().as_nanos());
    let mut body = Vec::with_capacity(bytes.len() + 1024);
    for (field, value) in [("folder", folder), ("name", target)] {
        let Some(value) = value else { continue };
        if value.chars().any(char::is_control) {
            return Reply::error(400, "Unacceptable folder or name");
        }
        body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n").bytes());
    }
    body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file}\"\r\nContent-Type: image/png\r\n\r\n").bytes());
    body.extend(bytes);
    body.extend(format!("\r\n--{boundary}--\r\n").bytes());

    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(120)))
        .http_status_as_error(false)
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        .build()
        .into();
    let sent = agent.post(URL).header("Authorization", format!("Bearer {key}")).content_type(format!("multipart/form-data; boundary={boundary}")).send(&body[..]);
    let mut answer = match sent {
        Ok(answer) => answer,
        Err(error) => return Reply::error(502, &format!("upload.zaes.dev unreachable: {error}")),
    };
    let status = answer.status().as_u16();
    let body: Value = answer.body_mut().read_to_vec().ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null);
    match body["url"].as_str() {
        Some(url) if (200..300).contains(&status) => {
            Reply::json(200, &json!({ "ok": true, "url": url, "duplicate": body["duplicate"] == true, "updated": body["updated"] == true }))
        }
        _ if status == 401 => Reply::error(502, "upload.zaes.dev: the API key was refused"),
        _ => Reply::error(502, &format!("upload.zaes.dev: {}", body["error"].as_str().map_or(format!("HTTP {status}"), str::to_string))),
    }
}
