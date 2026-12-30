//! Looking along: seeing the window as the user has it, in every tool, and trying things in it.
//! It is how something that looks wrong is shown to Claude while working on the app itself.
//!
//! Running code in a page can do whatever the page can, so it is off until the user turns it
//! on in File and settings, and it comes in through the same locked door as the rest
//! (claude.rs).

use serde_json::{json, Value};
use std::path::Path;
use std::sync::mpsc::channel;
use std::time::Duration;
use tauri::WebviewWindow;

pub const OFF: &str = "Looking along is off. Ask the user to turn on \"Claude can look along\" in Scriptorium, under File and settings.";
/// Runs before each page.
pub const LOG: &str = include_str!("look.js");
const TIME: Duration = Duration::from_secs(60);
const MOST: usize = 400_000;

const STATE: &str = "({
  page: location.pathname, title: document.title, window: [innerWidth, innerHeight], pixels: devicePixelRatio,
  buttons_and_text: getComputedStyle(document.documentElement).getPropertyValue('--ui-size').trim(),
  open_windows: [...document.querySelectorAll('.modal, .beside')].filter((one) => one.checkVisibility()).map((one) => one.id || one.getAttribute('aria-label')),
  focus: document.activeElement?.id || document.activeElement?.tagName.toLowerCase(),
  went_wrong: window.__log ?? [],
})";

pub fn is_ours(tool: &str) -> bool {
    matches!(tool, "look_at_app" | "run_in_app" | "devtools")
}

pub fn is_on(base: &Path) -> bool {
    std::fs::read(file(base)).ok().and_then(|file| serde_json::from_slice::<Value>(&file).ok()).is_some_and(|file| file["on"] == true)
}

pub fn turn(base: &Path, on: bool) -> std::io::Result<()> {
    std::fs::write(file(base), format!("{:#}\n", json!({ "on": on })))
}

fn file(base: &Path) -> std::path::PathBuf {
    base.join("look-along.json")
}

pub fn run(window: &WebviewWindow, tool: &str, wanted: &Value) -> Result<Value, String> {
    match tool {
        "look_at_app" => {
            let mut seen = evaluate(window, STATE)?;
            if window.is_minimized().unwrap_or(false) {
                seen["picture_missing"] = "The window is minimised.".into();
            } else {
                seen["picture"] = devtools(window, "Page.captureScreenshot", &json!({ "format": "png" }))?["data"].take();
            }
            Ok(seen)
        }
        "run_in_app" => {
            let code = wanted["code"].as_str().ok_or("Give the code to run.")?;
            Ok(json!({ "result": evaluate(window, &format!("(async () => {{ {code}\n }})()"))? }))
        }
        _ => {
            let method = wanted["method"].as_str().ok_or("Give a method, like Input.dispatchMouseEvent.")?;
            let none = json!({});
            Ok(json!({ "result": devtools(window, method, wanted.get("params").unwrap_or(&none))? }))
        }
    }
}

fn evaluate(window: &WebviewWindow, code: &str) -> Result<Value, String> {
    let mut done = devtools(window, "Runtime.evaluate", &json!({ "expression": code, "awaitPromise": true, "returnByValue": true, "userGesture": true }))?;
    if let Some(wrong) = done.get("exceptionDetails") {
        let what = &wrong["exception"];
        return Err(what["description"].as_str().or(what["value"].as_str()).or(wrong["text"].as_str()).unwrap_or("It failed").to_string());
    }
    let value = done["result"]["value"].take();
    if value.to_string().len() > MOST {
        return Err("That is too much to give back. Ask for a smaller part.".into());
    }
    Ok(value)
}

/// One request of the browser's own developer tools.
#[cfg(windows)]
fn devtools(window: &WebviewWindow, method: &str, params: &Value) -> Result<Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;
    let (sender, receiver) = channel();
    let (method, params) = (HSTRING::from(method), HSTRING::from(params.to_string()));
    let asked = window.with_webview(move |webview| {
        let answer = sender.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, text| {
            let _ = answer.send(result.map(|()| text).map_err(|error| error.to_string()));
            Ok(())
        }));
        // SAFETY: on the window's own thread, with strings that live until the call returns.
        let sent = unsafe { webview.controller().CoreWebView2().and_then(|view| view.CallDevToolsProtocolMethod(&method, &params, &handler)) };
        if let Err(error) = sent {
            let _ = sender.send(Err(error.to_string()));
        }
    });
    asked.map_err(|error| error.to_string())?;
    let text = receiver.recv_timeout(TIME).map_err(|_| "The window took too long to answer.")??;
    let done: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    match done["message"].as_str() {
        Some(why) if done.get("code").is_some() => Err(why.into()),
        _ => Ok(done),
    }
}

#[cfg(not(windows))]
fn devtools(_: &WebviewWindow, _: &str, _: &Value) -> Result<Value, String> {
    let _ = (channel::<()>(), TIME);
    Err("Only on Windows".into())
}
