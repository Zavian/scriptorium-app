//! The same pages and core as the app, on a local port, for the browser test suites.
//!
//!   cargo run -p scriptorium-serve -- <folder> [port]
//!
//! The folder holds data/, exports/ and .secrets/, so a test run stays in one place. A port can
//! be reached by any website open in a browser, so whatever writes or acts answers only its own
//! pages. The app itself has no port.

use scriptorium_core::{App, Request};
use std::io::Read;
use std::path::{absolute, Path};
use std::sync::Arc;

/// A little over the largest export, so that one is refused with a reason.
const MAX_BODY: u64 = 65 * 1024 * 1024;

fn main() {
    // The suites press "Show folder" too, and must not open windows on the desktop.
    std::env::set_var("SCRIPTORIUM_NO_OPEN", "1");
    let mut args = std::env::args().skip(1);
    let root = absolute(Path::new(&args.next().expect("Give the folder to keep data in."))).unwrap();
    let port: u16 = args.next().map_or(5181, |port| port.parse().expect("The port is a number."));
    let own = ["web", "server", "data", "docs", ".cache", ".git", "src-tauri", "crates"].map(|name| root.join(name)).to_vec();
    let app = Arc::new(App::new(&root.join("data"), root.join("exports"), root.join(".secrets/zaes-api-key.txt"), own, Some(root.join("docs/diorama-reference"))));
    let server = Arc::new(tiny_http::Server::http(("127.0.0.1", port)).expect("That port is taken."));
    println!("Scriptorium core at http://127.0.0.1:{port}/, exports in {}", app.export_folder().display());
    let warm = app.clone();
    std::thread::spawn(move || warm.warm_up());
    let workers: Vec<_> = (0..12).map(|_| {
        let (server, app) = (server.clone(), app.clone());
        std::thread::spawn(move || {
            while let Ok(request) = server.recv() {
                answer(&app, request, port);
            }
        })
    }).collect();
    for worker in workers {
        let _ = worker.join();
    }
}

fn answer(app: &App, mut request: tiny_http::Request, port: u16) {
    let header = |name: &'static str| request.headers().iter().find(|header| header.field.equiv(name)).map(|header| header.value.to_string());
    let own_page = match (header("Sec-Fetch-Site"), header("Origin")) {
        (Some(site), _) => site == "same-origin" || site == "none",
        (None, Some(origin)) => origin == format!("http://127.0.0.1:{port}") || origin == format!("http://localhost:{port}"),
        // Not a browser.
        (None, None) => true,
    };
    let since = header("If-Modified-Since");
    let (method, url) = (request.method().to_string(), request.url().to_string());
    if (method == "POST" || url.starts_with("/api/diorama/")) && !own_page {
        let refused = tiny_http::Response::from_string("{\"error\":\"This endpoint only answers the app’s own pages.\"}").with_status_code(403);
        let _ = request.respond(refused);
        return;
    }
    let mut body = Vec::new();
    let _ = request.as_reader().take(MAX_BODY).read_to_end(&mut body);
    let reply = app.handle(&Request { method: &method, url: &url, if_modified_since: since.as_deref(), body: &body });
    let headers = reply.headers.iter().filter_map(|(name, value)| tiny_http::Header::from_bytes(name.as_bytes(), value.as_bytes()).ok()).collect();
    let length = reply.body.len();
    let _ = request.respond(tiny_http::Response::new(reply.status.into(), headers, std::io::Cursor::new(reply.body), Some(length), None));
}
