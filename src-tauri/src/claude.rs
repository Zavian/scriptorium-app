//! Letting Claude make handouts. Two halves of the same .exe:
//!
//! `scriptorium.exe --mcp` is what Claude starts. It speaks MCP over its own input and output,
//! keeps nothing, and passes every request on to the app that is open.
//!
//! `Door` is that app's side: a port on this PC only, picked anew each time. A website can knock
//! on a local port too, so the first line has to be a key that is written to the app's own data
//! folder and nowhere else. What is asked for is done by the open Handouts page
//! (web/js/handouts/claude.js), with the same actions as its buttons. Looking along in all the
//! tools is look.rs.

#[cfg(chat)]
use crate::chat::Chat;
use crate::look;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};

const TOOLS: &str = include_str!("claude-tools.json");
const HANDOUTS: &str = "/editor.html";
const START: [&str; 2] = ["/", "/index.html"];
const MAX_REQUEST: u64 = 4 * 1024 * 1024;
const LOAD_TIME: Duration = Duration::from_secs(20);
const WORK_TIME: Duration = Duration::from_secs(90);
const CLOSED: &str = "Scriptorium is not open. Ask the user to open it, then try again.";

fn door_file(data: &Path) -> PathBuf {
    data.join("data").join("claude-door.json")
}

/// Whether the window has to go to Handouts first. Nothing is being made on the start screen, so
/// there is nothing to interrupt there; anywhere else the user is asked.
fn has_to_move(path: &str, tool: &str) -> Result<bool, &'static str> {
    if path == HANDOUTS {
        Ok(false)
    } else if tool == "open_handouts" || START.contains(&path) {
        Ok(true)
    } else {
        Err("The user has another tool of Scriptorium open. Ask them whether you may switch to Handouts, then call open_handouts.")
    }
}

pub struct Door {
    waiting: Mutex<HashMap<u64, Sender<Value>>>,
    asked: AtomicU64,
    /// Whether the user lets Claude look along.
    pub looking: AtomicBool,
    #[cfg(chat)]
    pub chat: Chat,
}

impl Door {
    pub fn new(data: &Path) -> Door {
        Door {
            waiting: Mutex::default(),
            asked: AtomicU64::new(0),
            looking: AtomicBool::new(look::is_on(data)),
            #[cfg(chat)]
            chat: Chat::open(data.join("claude-chat.json")),
        }
    }

    /// Opens the door and answers until the app closes.
    pub fn open(self: Arc<Self>, app: AppHandle, data: &Path) -> std::io::Result<()> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|error| std::io::Error::other(error.to_string()))?;
        let key: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let file = door_file(data);
        std::fs::create_dir_all(file.parent().expect("the door file is in a folder"))?;
        std::fs::write(file, json!({ "port": listener.local_addr()?.port(), "key": key }).to_string())?;
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (door, app, key) = (self.clone(), app.clone(), key.clone());
                std::thread::spawn(move || door.answer(stream, &app, &key));
            }
        });
        Ok(())
    }

    /// One request: the key, then what is wanted. Without the key there is no answer at all.
    fn answer(&self, mut stream: TcpStream, app: &AppHandle, key: &str) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let Ok(reading) = stream.try_clone() else { return };
        let mut reader = BufReader::new(reading.take(MAX_REQUEST));
        let mut line = String::new();
        if (&mut reader).take(key.len() as u64 + 2).read_line(&mut line).is_err() || line.trim_end() != key {
            return;
        }
        line.clear();
        if reader.read_line(&mut line).is_err() {
            return;
        }
        let Ok(wanted) = serde_json::from_str::<Value>(&line) else { return };
        // Looked up each time: it is another one after the work has moved to another folder.
        let window = app.get_webview_window("main").ok_or_else(|| CLOSED.to_string());
        let answer = window.and_then(|window| self.run(&window, wanted["tool"].as_str().unwrap_or_default(), &wanted["arguments"])).unwrap_or_else(|error| json!({ "error": error }));
        let _ = stream.write_all(format!("{answer}\n").as_bytes());
    }

    fn run(&self, window: &WebviewWindow, tool: &str, wanted: &Value) -> Result<Value, String> {
        if look::is_ours(tool) {
            if !self.looking.load(Ordering::SeqCst) {
                return Err(look::OFF.into());
            }
            return look::run(window, tool, wanted).map(|done| json!({ "ok": done }));
        }
        #[cfg(chat)]
        if crate::chat::is_ours(tool) {
            if !self.looking.load(Ordering::SeqCst) {
                return Err(look::OFF.into());
            }
            return self.chat.run(window, tool, wanted).map(|done| json!({ "ok": done }));
        }
        let url = window.url().map_err(|error| error.to_string())?;
        if has_to_move(url.path(), tool)? {
            window.eval(format!("location.href = '{HANDOUTS}'")).map_err(|error| error.to_string())?;
        }
        self.until_ready(window)?;
        if tool == "open_handouts" {
            return Ok(json!({ "ok": { "open": "Handouts" } }));
        }
        self.ask(window, WORK_TIME, |id| format!("runForClaude({id}, {}, {})", json!(tool), wanted))?.ok_or_else(|| "Scriptorium took too long to answer.".into())
    }

    fn until_ready(&self, window: &WebviewWindow) -> Result<(), String> {
        let start = Instant::now();
        while start.elapsed() < LOAD_TIME {
            let ready = self.ask(window, Duration::from_millis(400), |id| format!("if (window.scriptorium?.booted && window.runForClaude) fetch('/api/claude/answer?id={id}', {{ method: 'POST', body: 'true' }})"))?;
            if ready.is_some() {
                return Ok(());
            }
        }
        Err("Handouts did not open in time.".into())
    }

    /// Runs something in the page that ends by sending its answer to `/api/claude/answer`.
    fn ask(&self, window: &WebviewWindow, time: Duration, script: impl Fn(u64) -> String) -> Result<Option<Value>, String> {
        let id = self.asked.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = channel();
        self.waiting.lock().unwrap().insert(id, sender);
        let sent = window.eval(script(id)).map_err(|error| error.to_string());
        let answer = sent.map(|()| receiver.recv_timeout(time).ok());
        self.waiting.lock().unwrap().remove(&id);
        answer
    }

    /// The page's answer to one of those.
    pub fn answered(&self, id: Option<u64>, body: &[u8]) {
        let sender = id.and_then(|id| self.waiting.lock().unwrap().remove(&id));
        if let Some(sender) = sender {
            let _ = sender.send(serde_json::from_slice(body).unwrap_or(Value::Null));
        }
    }
}

/// `scriptorium.exe --mcp`: one JSON message a line, until Claude closes the other end.
pub fn relay(data: &Path) {
    let mut out = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { return };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(message) => reply(&message, |tool, wanted| pass_on(data, tool, wanted)),
            Err(_) => Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "That is not JSON" } })),
        };
        if let Some(reply) = reply {
            if writeln!(out, "{reply}").and_then(|()| out.flush()).is_err() {
                return;
            }
        }
    }
}

fn reply(message: &Value, call: impl Fn(&str, &Value) -> Result<Value, String>) -> Option<Value> {
    // Without an id it is only a notice.
    let id = message.get("id")?;
    let params = &message["params"];
    let result = match message["method"].as_str().unwrap_or_default() {
        "initialize" => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "scriptorium", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Works with the Scriptorium app that is open on this PC. For making handouts, start with look_at_project, and check pages with see_page before calling them done. When the user wants to show something in any tool of the app, or is working on the app itself, start with look_at_app.",
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": serde_json::from_str::<Value>(TOOLS).expect("claude-tools.json is checked by a test") }),
        "tools/call" => {
            let none = json!({});
            match call(params["name"].as_str().unwrap_or_default(), params.get("arguments").unwrap_or(&none)) {
                Ok(mut done) => {
                    let picture = done.as_object_mut().and_then(|done| done.remove("picture"));
                    let mut content = vec![json!({ "type": "text", "text": done.to_string() })];
                    content.extend(picture.map(|data| json!({ "type": "image", "data": data, "mimeType": "image/png" })));
                    json!({ "content": content })
                }
                Err(why) => json!({ "content": [{ "type": "text", "text": why }], "isError": true }),
            }
        }
        method => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("No method {method}") } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn pass_on(data: &Path, tool: &str, wanted: &Value) -> Result<Value, String> {
    let door: Value = std::fs::read(door_file(data)).ok().and_then(|file| serde_json::from_slice(&file).ok()).ok_or(CLOSED)?;
    let port = door["port"].as_u64().and_then(|port| u16::try_from(port).ok()).ok_or(CLOSED)?;
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).map_err(|_| CLOSED)?;
    let _ = stream.set_read_timeout(Some(LOAD_TIME + WORK_TIME + Duration::from_secs(10)));
    stream.write_all(format!("{}\n{}\n", door["key"].as_str().unwrap_or_default(), json!({ "tool": tool, "arguments": wanted })).as_bytes()).map_err(|_| CLOSED)?;
    let mut line = String::new();
    // An old key for a port that is now somebody else's gets nothing back.
    BufReader::new(stream).read_line(&mut line).map_err(|_| CLOSED)?;
    let mut answer: Value = serde_json::from_str(&line).map_err(|_| CLOSED)?;
    match answer["error"].as_str() {
        Some(why) => Err(why.into()),
        None => Ok(answer["ok"].take()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(message: Value) -> Option<Value> {
        reply(&message, |tool, _| match tool {
            "see_page" => Ok(json!({ "page": "Letter", "picture": "AAAA" })),
            _ => Err("no".into()),
        })
    }

    #[test]
    fn speaks_mcp() {
        let hello = ask(json!({ "id": 1, "method": "initialize", "params": { "protocolVersion": "2024-11-05" } })).unwrap();
        assert_eq!(hello["result"]["protocolVersion"], "2024-11-05");
        assert!(ask(json!({ "method": "notifications/initialized" })).is_none());
        assert_eq!(ask(json!({ "id": 2, "method": "what" })).unwrap()["error"]["code"], -32601);
        let tools = ask(json!({ "id": 3, "method": "tools/list" })).unwrap()["result"]["tools"].clone();
        assert!(tools.as_array().unwrap().iter().all(|tool| tool["name"].is_string() && tool["description"].is_string() && tool["inputSchema"]["type"] == "object"));
    }

    #[test]
    fn asks_before_leaving_another_tool() {
        assert_eq!(has_to_move("/editor.html", "make_page"), Ok(false));
        assert_eq!(has_to_move("/", "make_page"), Ok(true));
        assert!(has_to_move("/terrain.html", "make_page").is_err());
        assert_eq!(has_to_move("/terrain.html", "open_handouts"), Ok(true));
    }

    #[test]
    fn a_picture_comes_as_a_picture_and_a_refusal_as_one() {
        let seen = ask(json!({ "id": 1, "method": "tools/call", "params": { "name": "see_page" } })).unwrap();
        assert_eq!(seen["result"]["content"][1]["data"], "AAAA");
        assert_eq!(seen["result"]["content"][0]["text"], "{\"page\":\"Letter\"}");
        let refused = ask(json!({ "id": 2, "method": "tools/call", "params": { "name": "x" } })).unwrap();
        assert_eq!(refused["result"]["isError"], true);
    }
}
