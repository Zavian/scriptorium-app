//! Writing exported files. The only place the app creates files of the user's.
//!
//! A file goes to `<export folder>/<project>/<file>` and nowhere else: two checked names, never
//! a path. What is in it has to be what its name says.

use crate::{names, Reply};
use serde_json::{json, Value};
use std::path::Path;

pub const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_STACK_BYTES: usize = 1024 * 1024;

pub struct Kind {
    extension: &'static str,
    max: usize,
    too_large: &'static str,
    wrong: &'static str,
    looks_right: fn(&[u8]) -> bool,
}

pub static LAYER: Kind = Kind { extension: names::PNG, max: MAX_BYTES, too_large: "PNG too large", wrong: "Body is not a PNG", looks_right: looks_like_png };
pub static PROJECT: Kind = Kind { extension: names::PROJECT, max: MAX_BYTES, too_large: "Project file too large", wrong: "Body is not a diorama project file", looks_right: looks_like_project };
pub static STACK: Kind = Kind { extension: names::STACK, max: MAX_STACK_BYTES, too_large: "Stack file too large", wrong: "Body is not a diorama stack", looks_right: looks_like_stack };
pub static MODEL: Kind = Kind { extension: names::MODEL, max: MAX_BYTES, too_large: "Model too large", wrong: "Body is not a GLB model", looks_right: looks_like_glb };

pub fn looks_like_png(bytes: &[u8]) -> bool {
    bytes.len() > 8 && bytes.starts_with(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
}

fn looks_like_glb(bytes: &[u8]) -> bool {
    let word = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
    bytes.len() > 20 && bytes.starts_with(b"glTF") && word(4) == 2 && word(8) == bytes.len()
}

fn looks_like_project(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes)
        .is_ok_and(|file| file["kind"] == "scriptorium-diorama" && (file["document"].is_object() || file["document"].is_array()))
}

fn looks_like_stack(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes).is_ok_and(|file| file["format"] == "scriptorium-diorama-stack" && file["layers"].is_array())
}

pub fn write(kind: &Kind, root: &Path, project: &str, name: &str, bytes: &[u8]) -> Reply {
    if bytes.len() > kind.max {
        return Reply::error(413, kind.too_large);
    }
    if !names::safe_segment(project) || !names::safe_file(name, kind.extension) {
        return Reply::error(400, "Unacceptable project or file name");
    }
    if !(kind.looks_right)(bytes) {
        return Reply::error(415, kind.wrong);
    }
    let folder = root.join(project);
    let file = folder.join(name);
    if let Err(error) = std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&file, bytes)) {
        return Reply::error(500, &error.to_string());
    }
    let root_name = root.file_name().unwrap_or_default().to_string_lossy();
    Reply::json(200, &json!({ "ok": true, "path": file.to_string_lossy(), "relative": format!("{root_name}/{project}/{name}"), "bytes": bytes.len() }))
}
