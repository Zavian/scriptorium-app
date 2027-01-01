//! Puts a saved model, or pages of handouts, on the table of the Tabletop Simulator that is open on this PC.
//!
//! TTS listens on a port of its own for script editors: one JSON message per connection, and
//! what it has to say back goes to another port. It is only ever told to run the two scripts here, `tts-model.lua`
//! and `tts-pages.lua`, each with `tts-common.lua` before it.
//! Never message 1, which reloads the whole table.

use crate::{names, Reply};
use percent_encoding::{utf8_percent_encode, AsciiSet, CONTROLS};
use serde_json::{json, Value};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4, TcpListener, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

const TO_TTS: u16 = 39999;
const FROM_TTS: u16 = 39998;
const PATIENCE: Duration = Duration::from_secs(25);
/// What may not stand in a file address as it is.
const IN_ADDRESS: &AsciiSet = &CONTROLS.add(b' ').add(b'%').add(b'#').add(b'?').add(b'"').add(b'<').add(b'>').add(b']');

const MAX_PAGES: usize = 60;

fn address(file: &Path) -> String {
    format!("file:///{}", utf8_percent_encode(&file.to_string_lossy().replace('\\', "/"), IN_ADDRESS))
}

/// The job stands in a Lua text that ends at `]==]`. In JSON an `=` is only ever inside a text,
/// where it can be written another way, so nothing in a page's name can end it early.
fn script(work: &str, job: &Value) -> String {
    let job = job.to_string().replace("]=", "]\\u003d");
    format!("{}\n{work}", include_str!("tts-common.lua").replace("@JOB@", &job))
}

/// The size a model gets on the table: how many tiles wide the map is, and how wide one of them is
/// there. Without that last one it is as wide as a square of the table's own grid.
#[derive(Clone, Copy)]
pub struct Tiles {
    across: f64,
    unit: Option<f64>,
}

impl Tiles {
    pub fn read(across: Option<String>, unit: Option<String>) -> Option<Self> {
        let number = |text: Option<String>, most: f64| text.and_then(|text| text.parse::<f64>().ok()).filter(|value| *value > 0.01 && *value <= most);
        number(across, 1000.0).map(|across| Tiles { across, unit: number(unit, 100.0) })
    }
}

fn model_job(source: &str, project: &str, name: &str, nonce: &str, tiles: Option<Tiles>) -> String {
    let title = names::stem(name, names::MODEL).replace(['_', '-'], " ");
    script(include_str!("tts-model.lua"), &json!({ "nonce": nonce, "memo": format!("scriptorium:{project}/{name}"), "title": title, "source": source, "script": include_str!("tts-minis.lua"), "across": tiles.map(|tiles| tiles.across), "tile": tiles.and_then(|tiles| tiles.unit) }))
}

/// A page is a picture saved in the project's folder, which only this PC can read, or a link.
fn page(folder: &Path, page: &Value, nonce: &str) -> Result<Value, (u16, &'static str)> {
    let (id, title) = (page["id"].as_str().unwrap_or(""), page["title"].as_str().unwrap_or(""));
    if id.is_empty() || id.len() > 100 || title.len() > 400 {
        return Err((400, "Unacceptable page"));
    }
    let picture = match (page["url"].as_str(), page["file"].as_str()) {
        (Some(url), _) if url.starts_with("https://") && url.len() < 2000 => url.to_string(),
        (None, Some(name)) if names::safe_file(name, names::PNG) => {
            let file = folder.join(name);
            if !file.is_file() {
                return Err((404, "That page is not saved yet"));
            }
            address(&file)
        }
        _ => return Err((400, "Unacceptable page")),
    };
    // TTS keeps a picture by its address, so the same page changed needs another one.
    let picture = if picture.contains('?') { picture } else { format!("{picture}?v={}", utf8_percent_encode(nonce, percent_encoding::NON_ALPHANUMERIC)) };
    Ok(json!({ "memo": format!("scriptorium-page:{id}"), "title": title, "picture": picture, "wide": page["wide"].as_f64().filter(|wide| *wide > 0.05 && *wide < 20.0).unwrap_or(1.0) }))
}

pub fn send_pages(root: &Path, body: &Value) -> Reply {
    let project = body["project"].as_str().unwrap_or("");
    let Some(asked) = body["pages"].as_array().filter(|pages| (1..=MAX_PAGES).contains(&pages.len()) && names::safe_segment(project)) else {
        return Reply::error(400, "Unacceptable project or pages");
    };
    let nonce = crate::now_iso();
    match asked.iter().map(|one| page(&root.join(project), one, &nonce)).collect::<Result<Vec<_>, _>>() {
        Ok(pages) => run(&script(include_str!("tts-pages.lua"), &json!({ "nonce": nonce, "pages": pages })), &nonce),
        Err((status, why)) => Reply::error(status, why),
    }
}

fn answer(listener: &TcpListener, nonce: &str) -> Result<Value, String> {
    let until = Instant::now() + PATIENCE;
    while Instant::now() < until {
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(30));
                continue;
            }
            Err(error) => return Err(error.to_string()),
        };
        let mut text = Vec::new();
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
        let _ = stream.read_to_end(&mut text);
        let message: Value = serde_json::from_slice(&text).unwrap_or(Value::Null);
        let said = &message["customMessage"];
        if said["scriptorium"] == nonce {
            return match said["error"].as_str() {
                Some(why) => Err(why.into()),
                None => Ok(said.clone()),
            };
        }
        // Anything else it says is for a script editor.
    }
    Err("TTS did not answer. Is a table open, and are you its host?".into())
}

/// Puts a saved model on the table. `upload` gives it a link that everyone at the table can open;
/// without one TTS reads the file itself, which only this PC can.
pub fn send(root: &Path, project: &str, name: &str, upload: Option<&dyn Fn(&[u8]) -> Result<String, (u16, String)>>, tiles: Option<Tiles>) -> Reply {
    if !names::safe_segment(project) || !names::safe_file(name, names::MODEL) {
        return Reply::error(400, "Unacceptable project or file name");
    }
    let file = root.join(project).join(name);
    if !file.is_file() {
        return Reply::error(404, "That model is not saved yet");
    }
    let source = match upload {
        None => address(&file),
        Some(upload) => match std::fs::read(&file).map_err(|error| (500, error.to_string())).and_then(|bytes| upload(&bytes)) {
            // It ends in .glb as well, in case TTS goes by the end of a link to know what it is.
            Ok(link) => format!("{link}{}as=.glb", if link.contains('?') { '&' } else { '?' }),
            Err((status, why)) => return Reply::error(status, &why),
        },
    };
    let nonce = crate::now_iso();
    run(&model_job(&source, project, name, &nonce, tiles), &nonce)
}

/// Has TTS run a script, and waits for it to say how that went.
fn run(script: &str, nonce: &str) -> Reply {
    // A script editor may be listening already. Then it is sent without hearing back.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, FROM_TTS)).and_then(|one| one.set_nonblocking(true).map(|()| one)).ok();
    let message = json!({ "messageID": 3, "guid": "-1", "script": script });
    let sent = TcpStream::connect_timeout(&SocketAddrV4::new(Ipv4Addr::LOCALHOST, TO_TTS).into(), Duration::from_secs(3)).and_then(|mut stream| stream.write_all(message.to_string().as_bytes()));
    if sent.is_err() {
        return Reply::error(409, "Tabletop Simulator is not open on this PC");
    }
    match listener.map(|listener| answer(&listener, nonce)) {
        None => Reply::json(200, &json!({ "ok": true, "heard": false })),
        Some(Ok(said)) => Reply::json(200, &json!({ "ok": true, "heard": true, "replaced": said["replaced"], "wide": said["wide"], "deep": said["deep"], "tile": said["tile"], "pages": said["pages"] })),
        Some(Err(why)) => Reply::error(502, &why),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_holds_the_file_and_nothing_can_end_its_text_early() {
        let text = model_job(&address(Path::new("D:\\my maps\\a#b\\x.glb")), "My map", "x.glb", "n", None);
        assert!(text.contains("file:///D:/my%20maps/a%23b/x.glb"));
        assert!(text.contains("scriptorium:My map/x.glb") && !text.contains("@JOB@"));
        assert_eq!(text.matches("]==]").count(), 1);
        assert!(text.contains("\"across\":null"));
    }

    #[test]
    fn a_model_is_sized_by_tiles_only_when_the_numbers_make_sense() {
        let read = |across: &str, tile: Option<&str>| Tiles::read(Some(across.into()), tile.map(Into::into));
        assert!(["", "x", "0", "-4", "NaN", "inf", "99999"].iter().all(|across| read(across, None).is_none()));
        assert!(read("25", Some("nonsense")).unwrap().unit.is_none());
        let text = model_job("a", "b", "c.glb", "n", read("25", Some("1.7")));
        assert!(text.contains("\"across\":25.0") && text.contains("\"tile\":1.7"));
    }

    #[test]
    fn a_page_is_a_saved_picture_or_a_link_and_its_name_cannot_end_the_text() {
        let folder = Path::new("D:\\none");
        assert!(page(folder, &json!({ "id": "a", "title": "x", "file": "../x.png" }), "n").is_err());
        assert!(page(folder, &json!({ "id": "a", "title": "x", "url": "file:///C:/x.png" }), "n").is_err());
        assert!(page(folder, &json!({ "id": "a", "title": "x", "file": "not-there.png" }), "n").is_err());
        let fine = page(folder, &json!({ "id": "a", "title": "]==] .. os", "url": "https://x.dev/a.webp" }), "2:0").unwrap();
        assert_eq!(fine["picture"], "https://x.dev/a.webp?v=2%3A0");
        let text = script("", &json!({ "pages": [fine] }));
        assert_eq!(text.matches("]==]").count(), 1);
    }
}
