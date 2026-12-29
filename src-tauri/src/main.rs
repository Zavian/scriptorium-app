//! The Scriptorium window. The pages ask for things as if from a web server, and
//! `scriptorium_core` answers them here, inside the app: there is no port.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod claude;

use scriptorium_core::{App, Request};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::http::{Response, Uri};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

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

/// The page draws the top of the window itself (web/js/ui/window-bar.js), and this is what its
/// buttons do. The answer is whether the window is as large as the screen now.
fn window(app: &AppHandle, what: &str, post: bool) -> Response<Vec<u8>> {
    let done = app.get_webview_window("main").filter(|_| post).and_then(|window| {
        let done = match what {
            "minimize" => window.minimize(),
            "larger" if window.is_maximized().unwrap_or(false) => window.unmaximize(),
            "larger" => window.maximize(),
            "close" => window.close(),
            "state" => Ok(()),
            _ => return None,
        };
        done.and_then(|()| window.is_maximized()).ok()
    });
    let (status, body) = done.map_or((400, "{}".into()), |maximized| (200, format!("{{\"maximized\":{maximized}}}")));
    Response::builder().status(status).header("Content-Type", "application/json").body(body.into_bytes()).expect("our own headers are valid")
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        // The same folder Tauri gives the app below, without starting any of it.
        let data = home().or_else(|| std::env::var_os("APPDATA").map(|folder| PathBuf::from(folder).join(IDENTIFIER)));
        return claude::relay(&data.expect("Windows says where APPDATA is"));
    }
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(SCHEME, |context, request, responder| {
            let app = context.app_handle().state::<Arc<App>>().inner().clone();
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
                let since = request.headers().get("if-modified-since").and_then(|value| value.to_str().ok());
                let reply = app.handle(&Request { method: request.method().as_str(), url, if_modified_since: since, body: request.body() });
                let response = reply.headers.iter().fold(Response::builder().status(reply.status), |response, (name, value)| response.header(*name, value));
                responder.respond(response.body(reply.body).expect("our own headers are valid"));
            });
        })
        .setup(|tauri| {
            let home = home();
            let data = home.clone().map_or_else(|| tauri.path().app_data_dir(), Ok)?;
            let exports = home.clone().map_or_else(|| tauri.path().document_dir().map(|folder| folder.join("Scriptorium")), Ok)?.join("exports");
            std::fs::create_dir_all(&exports)?;
            let core = Arc::new(App::new(&data.join("data"), exports, data.join(".secrets/zaes-api-key.txt"), vec![data.join("data"), data.join("webview")], None));
            tauri.manage(core.clone());
            let door = Arc::new(claude::Door::default());
            tauri.manage(door.clone());
            std::thread::spawn(move || core.warm_up());

            let start: Uri = format!("{SCHEME}://localhost/").parse()?;
            let window = WebviewWindowBuilder::new(tauri, "main", WebviewUrl::CustomProtocol(start.to_string().parse()?))
                .title("Scriptorium")
                .inner_size(1500.0, 950.0)
                .min_inner_size(1000.0, 650.0)
                // The page draws its own top; Windows still gives it a shadow and round corners.
                .decorations(false)
                .shadow(true)
                .data_directory(data.join("webview"))
                // No reloading, printing, searching or zooming the page, and Paste in our own menu.
                .browser_accelerator_keys(false)
                .enable_clipboard_access()
                // Lets the pages have files dropped on them.
                .disable_drag_drop_handler()
                .on_navigation(|url| url.scheme() == "blob" || is_ours(url.host_str()))
                .on_document_title_changed(|window, title| {
                    let _ = window.set_title(&title);
                })
                .build()?;
            // Everything else works without it.
            if let Err(error) = door.open(window, &data) {
                eprintln!("Claude cannot reach the app: {error}");
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}
