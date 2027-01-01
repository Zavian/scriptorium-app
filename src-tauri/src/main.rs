//! The Scriptorium window. The pages ask for things as if from a web server, and
//! `scriptorium_core` answers them here, inside the app: there is no port.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// Not in this repository, so nor in any build made from it (build.rs).
#[cfg(chat)]
#[path = "../chat/chat.rs"]
mod chat;
mod claude;
mod look;
mod place;

use scriptorium_core::{update, App, Request};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::http::{Response, Uri};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const SCHEME: &str = "scriptorium";
/// As in tauri.conf.json.
const IDENTIFIER: &str = "dev.scriptorium.app";

/// Windows shows the scheme as http://scriptorium.localhost/.
fn is_ours(host: Option<&str>) -> bool {
    matches!(host, Some("localhost" | "scriptorium.localhost"))
}

/// SCRIPTORIUM_HOME keeps everything in one folder, for trying things out.
fn home() -> Option<PathBuf> {
    std::env::var_os("SCRIPTORIUM_HOME").map(PathBuf::from)
}

/// SCRIPTORIUM_HIDDEN=1 keeps the window off the screen and out of the taskbar, for the tests.
/// It is still drawn: one that is not visible stops, and then there is nothing to test.
fn is_hidden() -> bool {
    std::env::var("SCRIPTORIUM_HIDDEN").as_deref() == Ok("1")
}

/// Right under the lowest screen. Windows picks a place of its own for a window that would open
/// further away than that.
fn off_screen(app: &AppHandle) -> Option<(f64, f64)> {
    let lowest = app.available_monitors().ok()?.into_iter().max_by_key(|screen| screen.position().y + screen.size().height as i32)?;
    let place = lowest.position().to_logical::<f64>(lowest.scale_factor());
    Some((place.x, place.y + lowest.size().to_logical::<f64>(lowest.scale_factor()).height))
}

/// The page draws the top of the window itself (web/js/ui/window-bar.js), and this is what its
/// buttons do. The answer is whether the window is as large as the screen now.
fn window(app: &AppHandle, what: &str, post: bool) -> Response<Vec<u8>> {
    let done = app.get_webview_window("main").filter(|_| post).and_then(|window| {
        let done = match what {
            "minimize" => window.minimize(),
            "larger" if window.is_maximized().unwrap_or(false) => window.unmaximize(),
            // That would bring it back on the screen.
            "larger" if is_hidden() => Ok(()),
            "larger" => window.maximize(),
            "close" => window.close(),
            "state" => Ok(()),
            _ => return None,
        };
        done.and_then(|()| window.is_maximized()).ok()
    });
    done.map_or_else(|| answer(400, &json!({})), |maximized| answer(200, &json!({ "maximized": maximized })))
}

fn answer(status: u16, body: &Value) -> Response<Vec<u8>> {
    Response::builder().status(status).header("Content-Type", "application/json").body(body.to_string().into_bytes()).expect("our own headers are valid")
}

/// Where everything is kept, and what serves the pages from there.
struct Work {
    /// The app's own folder. The key and the note of where the work is stay in it.
    base: PathBuf,
    /// Where files are saved while the work is in the app's own folder.
    exports: PathBuf,
    now: Mutex<(PathBuf, Arc<App>)>,
    problem: Mutex<Option<String>>,
    /// The window closes and opens again, and the app should not end with it.
    moving: AtomicBool,
}

impl Work {
    fn open(base: PathBuf, exports: PathBuf) -> Work {
        let (folder, problem) = place::find(&base);
        let core = Work::core(&base, &exports, &folder);
        Work { base, exports, now: Mutex::new((folder, core)), problem: Mutex::new(problem), moving: AtomicBool::new(false) }
    }

    /// Saved files go in the folder with the work, once that is one the user chose.
    fn core(base: &Path, exports: &Path, folder: &Path) -> Arc<App> {
        let exports = if folder == base { exports.to_path_buf() } else { folder.join("exports") };
        if let Err(error) = std::fs::create_dir_all(&exports) {
            eprintln!("{} could not be made: {error}", exports.display());
        }
        let core = Arc::new(App::new(&folder.join("data"), exports, base.join(".secrets/zaes-api-key.txt"), vec![folder.join("data"), folder.join("webview"), base.join("data"), base.join("webview")], None));
        let warm = core.clone();
        std::thread::spawn(move || warm.warm_up());
        core
    }

    fn folder(&self) -> PathBuf {
        self.now.lock().unwrap().0.clone()
    }

    fn app(&self) -> Arc<App> {
        self.now.lock().unwrap().1.clone()
    }

    /// The pages' own storage is in the folder and in use as long as there is a window. So the
    /// window closes, the work is copied, and it opens again in the same place.
    fn go(&self, app: &AppHandle, to: &Path) {
        let from = self.folder();
        let old = app.get_webview_window("main");
        let look = old.as_ref().and_then(|window| Some((window.outer_position().ok()?, window.inner_size().ok()?, window.is_maximized().ok()?)));
        if let Some(window) = old {
            let _ = window.destroy();
        }
        let done = if !place::wait_until_free(&from) {
            Err("the window did not let go of it".to_string())
        } else if place::has_work(to) {
            Ok(())
        } else {
            place::copy(&from, to).map_err(|error| error.to_string())
        };
        match done.and_then(|()| place::keep(&self.base, to).map_err(|error| error.to_string())) {
            Ok(()) => *self.now.lock().unwrap() = (to.to_path_buf(), Work::core(&self.base, &self.exports, to)),
            Err(why) => *self.problem.lock().unwrap() = Some(format!("Your work is still in {}: {why}.", from.display())),
        }
        match open_window(app, &self.folder()) {
            Ok(window) => {
                if let Some((position, size, maximized)) = look {
                    let _ = if maximized { window.maximize() } else { window.set_size(size).and_then(|()| window.set_position(position)) };
                }
                if !is_hidden() {
                    let _ = window.set_focus();
                }
            }
            Err(error) => {
                eprintln!("The window did not open again: {error}");
                app.exit(1);
            }
        }
        self.moving.store(false, Ordering::SeqCst);
    }

    /// `/api/place`: which folder it is, whether another will do, choosing one, and going there.
    fn handle(self: Arc<Self>, app: &AppHandle, what: &str, post: bool, body: &[u8]) -> Response<Vec<u8>> {
        let own = self.folder() == self.base;
        let wanted = serde_json::from_slice::<Value>(body).ok().and_then(|body| body["folder"].as_str().map(PathBuf::from));
        match (what, post) {
            ("", false) => answer(200, &json!({ "folder": self.folder(), "own": own, "base": self.base, "exports": self.app().exports(), "problem": self.problem.lock().unwrap().take() })),
            #[cfg(windows)]
            ("/browse", true) => {
                let owner = app.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|handle| handle.0 as isize);
                answer(200, &json!({ "folder": place::browse(owner) }))
            }
            ("/check" | "/go", true) => {
                let Some(to) = wanted else { return answer(400, &json!({ "error": "Give a folder" })) };
                if let Err(why) = place::check(&to, &self.folder()) {
                    return answer(400, &json!({ "error": why }));
                }
                if what == "/go" {
                    if self.moving.swap(true, Ordering::SeqCst) {
                        return answer(409, &json!({ "error": "It is on its way already" }));
                    }
                    let app = app.clone();
                    std::thread::spawn(move || {
                        // The page hears the answer first.
                        std::thread::sleep(Duration::from_millis(300));
                        self.go(&app, &to);
                    });
                    return answer(200, &json!({ "ok": true }));
                }
                answer(200, &json!({ "ok": true, "hasWork": place::has_work(&to) }))
            }
            _ => answer(404, &json!({ "error": "Not found" })),
        }
    }
}

/// `folder` is where the work is.
fn open_window(app: &AppHandle, folder: &Path) -> Result<WebviewWindow, Box<dyn std::error::Error>> {
    let start: Uri = format!("{SCHEME}://localhost/").parse()?;
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(start.to_string().parse()?))
        .title("Scriptorium")
        .inner_size(1500.0, 950.0)
        .min_inner_size(1000.0, 650.0)
        // The page draws its own top; Windows still gives it a shadow and round corners.
        .decorations(false)
        .shadow(true)
        .initialization_script(look::LOG)
        .data_directory(folder.join("webview"))
        // No reloading, printing, searching or zooming the page, and Paste in our own menu.
        .browser_accelerator_keys(false)
        // Nor its own list of what was typed in a box before.
        .general_autofill_enabled(false)
        .enable_clipboard_access()
        // Lets the pages have files dropped on them.
        .disable_drag_drop_handler()
        .on_navigation(|url| url.scheme() == "blob" || is_ours(url.host_str()))
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });
    #[cfg(chat)]
    let window = window.initialization_script(chat::START);
    let window = if is_hidden() {
        let (x, y) = off_screen(app).ok_or("there is no screen to stay off")?;
        window.position(x, y).shadow(false).focused(false).skip_taskbar(true)
    } else {
        window
    };
    Ok(window.build()?)
}

/// Where this program is, also after an update has put another in its place.
fn program() -> PathBuf {
    static PROGRAM: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    PROGRAM.get_or_init(|| std::env::current_exe().expect("Windows says where a program is")).clone()
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        // The same folder Tauri gives the app below, without starting any of it.
        let data = home().or_else(|| std::env::var_os("APPDATA").map(|folder| PathBuf::from(folder).join(IDENTIFIER)));
        return claude::relay(&data.expect("Windows says where APPDATA is"));
    }
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(SCHEME, |context, request, responder| {
            let work = context.app_handle().state::<Arc<Work>>().inner().clone();
            let door = context.app_handle().state::<Arc<claude::Door>>().inner().clone();
            let handle = context.app_handle().clone();
            std::thread::spawn(move || {
                let url = request.uri().path_and_query().map_or("/", |url| url.as_str());
                if let Some(id) = url.strip_prefix("/api/claude/answer?id=") {
                    door.answered(id.parse().ok(), request.body());
                    return responder.respond(Response::builder().status(204).body(Vec::new()).expect("our own headers are valid"));
                }
                if let Some(what) = url.strip_prefix("/api/window/") {
                    return responder.respond(window(&handle, what, request.method() == "POST"));
                }
                let (path, post) = (url.split('?').next().unwrap_or(url), request.method() == "POST");
                if path == "/api/claude/look" {
                    if post {
                        let on = request.body() == b"true";
                        if let Err(error) = look::turn(&work.base, on) {
                            return responder.respond(answer(500, &json!({ "error": error.to_string() })));
                        }
                        door.looking.store(on, Ordering::SeqCst);
                        #[cfg(chat)]
                        chat::tell(&handle);
                    }
                    return responder.respond(answer(200, &json!({ "on": door.looking.load(Ordering::SeqCst) })));
                }
                #[cfg(chat)]
                if let Some(reply) = door.chat.handle(path, post, request.body(), door.looking.load(Ordering::SeqCst)) {
                    return responder.respond(reply);
                }
                if let Some(what) = path.strip_prefix("/api/place") {
                    return responder.respond(work.handle(&handle, what, post, request.body()));
                }
                if post && path == "/api/update/restart" {
                    handle.restart()
                }
                let app = work.app();
                let since = request.headers().get("if-modified-since").and_then(|value| value.to_str().ok());
                let reply = if post && path == "/api/update/install" {
                    app.install_update(&program())
                } else {
                    app.handle(&Request { method: request.method().as_str(), url, if_modified_since: since, body: request.body() })
                };
                let response = reply.headers.iter().fold(Response::builder().status(reply.status), |response, (name, value)| response.header(*name, value));
                responder.respond(response.body(reply.body).expect("our own headers are valid"));
            });
        })
        .setup(|tauri| {
            let home = home();
            let data = home.clone().map_or_else(|| tauri.path().app_data_dir(), Ok)?;
            let exports = home.clone().map_or_else(|| tauri.path().document_dir().map(|folder| folder.join("Scriptorium")), Ok)?.join("exports");
            let work = Arc::new(Work::open(data.clone(), exports));
            tauri.manage(work.clone());
            let door = Arc::new(claude::Door::new(&data));
            tauri.manage(door.clone());
            std::thread::spawn(|| update::clean(&program()));
            open_window(tauri.handle(), &work.folder())?;
            // Everything else works without it.
            if let Err(error) = door.open(tauri.handle().clone(), &data) {
                eprintln!("Claude cannot reach the app: {error}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the window could not be opened")
        .run(|app, event| {
            if let RunEvent::ExitRequested { code: None, api, .. } = event {
                if app.state::<Arc<Work>>().moving.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        });
}
