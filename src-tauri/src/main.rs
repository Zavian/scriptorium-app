//! The Scriptorium window. The pages ask for things as if from a web server, and
//! `scriptorium_core` answers them here, inside the app: there is no port.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use scriptorium_core::{App, Request};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::http::{Response, Uri};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const SCHEME: &str = "scriptorium";

/// Windows shows the scheme as http://scriptorium.localhost/.
fn is_ours(host: Option<&str>) -> bool {
    matches!(host, Some("localhost" | "scriptorium.localhost"))
}

fn main() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(SCHEME, |context, request, responder| {
            let app = context.app_handle().state::<Arc<App>>().inner().clone();
            std::thread::spawn(move || {
                let url = request.uri().path_and_query().map_or("/", |url| url.as_str());
                let since = request.headers().get("if-modified-since").and_then(|value| value.to_str().ok());
                let reply = app.handle(&Request { method: request.method().as_str(), url, if_modified_since: since, body: request.body() });
                let response = reply.headers.iter().fold(Response::builder().status(reply.status), |response, (name, value)| response.header(*name, value));
                responder.respond(response.body(reply.body).expect("our own headers are valid"));
            });
        })
        .setup(|tauri| {
            // SCRIPTORIUM_HOME keeps everything in one folder, for trying things out.
            let home = std::env::var_os("SCRIPTORIUM_HOME").map(PathBuf::from);
            let data = home.clone().map_or_else(|| tauri.path().app_data_dir(), Ok)?;
            let exports = home.clone().map_or_else(|| tauri.path().document_dir().map(|folder| folder.join("Scriptorium")), Ok)?.join("exports");
            std::fs::create_dir_all(&exports)?;
            let core = Arc::new(App::new(&data.join("data"), exports, data.join(".secrets/zaes-api-key.txt"), vec![data.join("data"), data.join("webview")], None));
            tauri.manage(core.clone());
            std::thread::spawn(move || core.warm_up());

            let start: Uri = format!("{SCHEME}://localhost/terrain.html").parse()?;
            WebviewWindowBuilder::new(tauri, "main", WebviewUrl::CustomProtocol(start.to_string().parse()?))
                .title("Scriptorium")
                .inner_size(1500.0, 950.0)
                .min_inner_size(1000.0, 650.0)
                .data_directory(data.join("webview"))
                // Lets the pages have files dropped on them.
                .disable_drag_drop_handler()
                .on_navigation(|url| url.scheme() == "blob" || is_ours(url.host_str()))
                .on_document_title_changed(|window, title| {
                    let _ = window.set_title(&title);
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}
