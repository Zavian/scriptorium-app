//! Everything behind the pages: fonts, exports, uploads and the pages themselves.
//!
//! `App::handle` takes a request and gives a reply, and knows nothing of windows or ports. The
//! app calls it from its own window, where no other program or website can reach it.
//! `crates/serve` puts the same thing on a local port for the browser test suites.

mod exports;
mod fonts;
mod names;
mod net;
mod root;
mod tts;
pub mod update;
mod upload;

use rust_embed::RustEmbed;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The pages. Read from disk in a debug build, so an edit shows on reload; inside the .exe in a
/// release build.
#[derive(RustEmbed)]
#[folder = "../../web"]
struct Web;

pub struct Reply {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    fn json(status: u16, body: &Value) -> Reply {
        Reply { status, headers: vec![("Content-Type", "application/json; charset=utf-8".into()), ("Cache-Control", "no-store".into())], body: body.to_string().into_bytes() }
    }
    fn error(status: u16, message: &str) -> Reply {
        Reply::json(status, &json!({ "error": message }))
    }
    fn text(status: u16, text: String) -> Reply {
        Reply { status, headers: vec![("Content-Type", "text/plain; charset=utf-8".into())], body: text.into_bytes() }
    }
}

pub struct Request<'a> {
    pub method: &'a str,
    /// Path and query, still percent-encoded.
    pub url: &'a str,
    pub if_modified_since: Option<&'a str>,
    pub body: &'a [u8],
}

pub struct App {
    root: root::ExportRoot,
    fonts: fonts::Fonts,
    key_file: PathBuf,
    updates: update::Updates,
    reference: Option<PathBuf>,
}

fn decode(text: &str) -> String {
    percent_encoding::percent_decode_str(text).decode_utf8_lossy().into_owned()
}

fn query(url: &str, name: &str) -> Option<String> {
    let pairs = url.split_once('?')?.1.split('&').map(|pair| pair.split_once('=').unwrap_or((pair, "")));
    pairs.into_iter().find(|(key, _)| *key == name).map(|(_, value)| decode(&value.replace('+', " ")))
}

pub(crate) fn save_json(path: &Path, value: &Value) -> std::io::Result<()> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(path, format!("{value:#}\n"))
}

/// The time as JavaScript's `toISOString` writes it.
pub(crate) fn now_iso() -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let days = (now.as_secs() / 86400) as i64 + 719_468;
    let (era, rest) = (days.div_euclid(146_097), days.rem_euclid(146_097));
    let year = (rest - rest / 1460 + rest / 36524 - rest / 146_096) / 365;
    let day = rest - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let (d, m) = (day - (153 * month + 2) / 5 + 1, if month < 10 { month + 3 } else { month - 9 });
    let s = now.as_secs() % 86400;
    format!("{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", year + era * 400 + i64::from(m <= 2), s / 3600, s / 60 % 60, s % 60, now.subsec_millis())
}

impl App {
    /// `data` holds settings, `exports` is where files go unless another folder is chosen.
    /// `reference` adds the folder of test pictures to /reference/, for the test suites.
    pub fn new(data: &Path, exports: PathBuf, key_file: PathBuf, own: Vec<PathBuf>, reference: Option<PathBuf>) -> App {
        App { root: root::ExportRoot::load(exports, data.join("diorama-export-root.json"), own), fonts: fonts::Fonts::new(data), key_file, updates: update::Updates::default(), reference }
    }

    /// Reads the fonts ahead of the first page that needs them.
    pub fn warm_up(&self) {
        self.fonts.library(false);
    }

    /// Puts the newest version in the place of the running one. It is used from the next start.
    pub fn install_update(&self, exe: &Path) -> Reply {
        match self.updates.install(exe) {
            Ok(version) => Reply::json(200, &json!({ "ok": true, "version": version })),
            Err(why) => Reply::error(502, &why),
        }
    }

    pub fn exports(&self) -> PathBuf {
        self.root.current()
    }

    pub fn export_folder(&self) -> PathBuf {
        self.root.current()
    }

    pub fn handle(&self, request: &Request) -> Reply {
        let path = request.url.split(['?', '#']).next().unwrap_or("/");
        let post = request.method == "POST";
        let param = |name| query(request.url, name);
        let write = |kind| {
            if !post {
                return Reply::error(405, "Use POST");
            }
            exports::write(kind, &self.root.current(), &param("project").unwrap_or_default(), &param("name").unwrap_or_default(), request.body)
        };
        let some = |name| param(name).filter(|value| !value.is_empty());
        let place = || upload::Place { folder: some("folder"), name: some("target") };
        let body = || serde_json::from_slice::<Value>(request.body).unwrap_or(Value::Null);
        match path {
            "/api/fonts" => {
                let library = self.fonts.library(param("refresh").is_some());
                Reply { status: 200, headers: vec![("Content-Type", "application/json; charset=utf-8".into()), ("Cache-Control", "no-store".into())], body: library.json.clone() }
            }
            "/api/fonts/override" if post => self.fonts.set_override(&body()),
            "/api/fonts/more" => self.fonts.more(),
            "/api/fonts/add" if post => self.fonts.add(&body()),
            "/api/diorama/export" if request.method == "GET" => Reply::json(200, &self.root.describe()),
            "/api/diorama/export" => write(&exports::LAYER),
            "/api/diorama/project" => write(&exports::PROJECT),
            "/api/diorama/stack" => write(&exports::STACK),
            "/api/diorama/model" => write(&exports::MODEL),
            "/api/tts/send" if post => {
                let name = param("name").unwrap_or_default();
                let up = |bytes: &[u8]| upload::model(&self.key_file, bytes, &name, &place());
                tts::send(&self.root.current(), &param("project").unwrap_or_default(), &name, (param("to").as_deref() == Some("zaes")).then_some(&up), tts::Tiles::read(param("tiles"), param("tile")))
            }
            "/api/diorama/export-root" if post => {
                let body = body();
                let done = match &body["root"] {
                    Value::Null => self.root.set(None),
                    Value::String(path) => self.root.set(Some(path)),
                    _ => Err("Give a folder path.".into()),
                };
                match done {
                    Ok(()) => Reply::json(200, &self.root.describe()),
                    Err(why) => Reply::error(400, &why),
                }
            }
            "/api/diorama/open-folder" if post => match self.root.open(body()["project"].as_str()) {
                Ok(folder) => Reply::json(200, &json!({ "ok": true, "path": folder.to_string_lossy() })),
                Err(why) => Reply::error(400, &why),
            },
            "/api/diorama/zaes-upload" if request.method == "GET" => Reply::json(200, &json!({ "ok": true, "configured": upload::key(&self.key_file).is_some() })),
            "/api/zaes/key" if post => match body()["key"].as_str() {
                Some(typed) => upload::keep_key(&self.key_file, typed),
                None => Reply::error(400, "Give a key"),
            },
            "/api/update" => Reply::json(200, &self.updates.look(param("fresh").is_some())),
            "/api/tts/pages" if post => tts::send_pages(&self.root.current(), &body()),
            "/api/diorama/zaes-upload" if post => upload::send(&self.key_file, request.body, &param("name").unwrap_or_default(), &place()),
            "/api/fonts/override" | "/api/fonts/add" | "/api/tts/send" | "/api/tts/pages" | "/api/zaes/key" | "/api/diorama/export-root" | "/api/diorama/open-folder" => Reply::error(405, "Use POST"),
            _ => {
                if let Some(id) = path.strip_prefix("/api/fonts/file/") {
                    self.fonts.file(&decode(id))
                } else if path.starts_with("/api/") {
                    Reply::error(404, &format!("Unknown endpoint: {path}"))
                } else {
                    self.page(&decode(path), request.if_modified_since)
                }
            }
        }
    }

    fn page(&self, path: &str, since: Option<&str>) -> Reply {
        let name = if path == "/" { "index.html" } else { path.trim_start_matches('/') };
        let (bytes, modified) = match Web::get(name) {
            Some(file) => (file.data.into_owned(), file.metadata.last_modified().map(|secs| UNIX_EPOCH + Duration::from_secs(secs))),
            None => {
                // One plain file name, so nothing can point outside the folder.
                let extra = name.strip_prefix("reference/").filter(|file| names::safe_segment(file));
                let extra = extra.zip(self.reference.as_ref()).map(|(file, folder)| folder.join(file));
                match extra.and_then(|file| std::fs::read(&file).ok().map(|bytes| (bytes, file.metadata().and_then(|info| info.modified()).ok()))) {
                    Some(found) => found,
                    None => return Reply::text(404, format!("ENOENT: {path}")),
                }
            }
        };
        let mut headers = vec![("Cache-Control", "no-cache".to_string())];
        if let Some(modified) = modified {
            headers.push(("Last-Modified", httpdate::fmt_http_date(modified)));
            let whole = |time: SystemTime| time.duration_since(UNIX_EPOCH).map(|time| time.as_secs()).unwrap_or(0);
            if since.and_then(|since| httpdate::parse_http_date(since).ok()).is_some_and(|since| whole(modified) <= whole(since)) {
                return Reply { status: 304, headers, body: Vec::new() };
            }
        }
        let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        let kind = match extension.as_str() {
            "html" => "text/html; charset=utf-8",
            "js" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "json" => "application/json; charset=utf-8",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "ico" => "image/x-icon",
            "woff2" => "font/woff2",
            _ => "application/octet-stream",
        };
        headers.push(("Content-Type", kind.into()));
        Reply { status: 200, headers, body: bytes }
    }
}
