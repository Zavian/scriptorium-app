//! Free fonts from the internet: the list of Fontsource, which has all of Google Fonts and more,
//! and adding one to this PC. An added font is an ordinary file in the app's own folder, so it
//! works offline from then on. Nothing here runs unless somebody is looking for a font.

use super::{woff2, FontFile, Fonts};
use crate::Reply;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const LIST: &str = "https://api.fontsource.org/v1/fonts";
const FILES: &str = "https://cdn.jsdelivr.net/fontsource/fonts";
const MAX_FONT: u64 = 20 * 1024 * 1024;

/// Another place to get them from, which is how the tests do without the internet.
fn place(name: &str, usual: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| usual.into())
}

fn get(url: &str, most: u64) -> Result<Vec<u8>, String> {
    let mut answer = crate::net::agent(60).get(url).call().map_err(|error| error.to_string())?;
    answer.body_mut().with_config().limit(most).read_to_vec().map_err(|error| error.to_string())
}

/// What the page needs of each, without the ones that are only icons.
fn read_list() -> Result<Vec<Value>, String> {
    let all: Vec<Value> = serde_json::from_slice(&get(&place("SCRIPTORIUM_FONT_LIST", LIST), MAX_FONT)?).map_err(|error| error.to_string())?;
    Ok(for_the_page(&all))
}

/// The library says `icons` in the category. Its `type` is where a font is from: `google` or `other`.
fn for_the_page(all: &[Value]) -> Vec<Value> {
    let is_icons = |font: &Value| font["category"] == "icons" || font["type"] == "icons";
    let mut fonts: Vec<Value> = all.iter().filter(|font| !is_icons(font) && font["id"].as_str().is_some_and(safe_id)).map(|font| json!({
        "id": font["id"], "name": font["family"], "kind": font["category"], "weights": font["weights"], "styles": font["styles"],
        "subset": letters(font), "license": font["license"], "variable": font["variable"] == true,
        "from": if font["type"] == "google" { "google" } else { "other" },
    })).collect();
    fonts.sort_by_key(|font| font["name"].as_str().unwrap_or("").to_lowercase());
    fonts
}

/// Every file has the letters of one script. A font made for Korean has ours in a file of their
/// own, and with the usual one the words would be shown in some other font.
fn letters(font: &Value) -> Value {
    let has_latin = font["subsets"].as_array().is_some_and(|all| all.iter().any(|one| one == "latin"));
    if has_latin { "latin".into() } else { font["defSubset"].clone() }
}

/// It becomes part of a file name and of an address.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() < 80 && !id.starts_with('-') && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// Regular and bold, and their italics, or the nearest it has.
fn faces(font: &Value) -> Vec<(u64, String)> {
    let weights: Vec<u64> = font["weights"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
    let nearest = |to: u64| weights.iter().copied().min_by_key(|weight| weight.abs_diff(to));
    let mut chosen: Vec<u64> = [400, 700].into_iter().filter_map(nearest).collect();
    chosen.dedup();
    let styles = font["styles"].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|style| ["normal", "italic"].contains(style));
    styles.flat_map(|style| chosen.iter().map(move |weight| (*weight, style.to_string()))).collect()
}

/// The files of one added font. Every one is `<id>_<weight>-<style>.woff2` (`.ttf` before), and no id has a `_`.
fn files_of(folder: &Path, id: &str) -> Vec<PathBuf> {
    let start = format!("{id}_");
    std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().starts_with(&start))).collect()
}

impl Fonts {
    pub fn more(&self) -> Reply {
        let mut kept = self.online.lock().unwrap();
        if kept.is_none() {
            match read_list() {
                Ok(list) => *kept = Some(list),
                Err(why) => return Reply::error(502, &format!("The font library could not be reached ({why}).")),
            }
        }
        Reply::json(200, &json!({ "fonts": *kept, "added": self.added_ids(), "files": place("SCRIPTORIUM_FONT_FILES", FILES) }))
    }

    fn added_ids(&self) -> Vec<String> {
        let names = std::fs::read_dir(&self.added).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned());
        let mut ids: Vec<String> = names.filter_map(|name| Some(name.split_once('_')?.0.to_string())).collect();
        ids.sort();
        ids.dedup();
        ids
    }

    pub fn add(&self, body: &Value) -> Reply {
        let id = body["id"].as_str().unwrap_or("");
        if !safe_id(id) {
            return Reply::error(400, "Which font?");
        }
        if body["remove"] == true {
            let files = files_of(&self.added, id);
            for file in &files {
                if let Err(error) = std::fs::remove_file(file) {
                    return Reply::error(500, &format!("Could not remove it: {error}"));
                }
            }
            self.changed(|read| read.faces.retain(|face| !files.contains(&face.path)));
            return Reply::json(200, &json!({ "ok": true }));
        }
        let font = self.online.lock().unwrap().iter().flatten().find(|font| font["id"] == id).cloned();
        let Some(font) = font else { return Reply::error(404, "That font is not in the library.") };
        let subset = font["subset"].as_str().filter(|subset| safe_id(subset)).unwrap_or("latin");
        let mut got = Vec::new();
        for (weight, style) in faces(&font) {
            // Every font in the library has this kind of file. A quarter of those that are not
            // Google's have no .ttf.
            let url = format!("{}/{id}@latest/{subset}-{weight}-{style}.woff2", place("SCRIPTORIUM_FONT_FILES", FILES));
            match get(&url, MAX_FONT) {
                Ok(bytes) if woff2::is_woff2(&bytes) => got.push((format!("{id}_{weight}-{style}.woff2"), bytes)),
                Ok(_) => return Reply::error(502, "What came back is not a font."),
                Err(why) if why.contains("404") => return Reply::error(502, &format!("The library lists it but does not have its file ({}).", url.rsplit('/').next().unwrap_or(""))),
                Err(why) => return Reply::error(502, &format!("It could not be fetched ({why}). Check the internet connection and try again.")),
            }
        }
        // Written only once all of them are here, so there is never half a font.
        let mut files = Vec::new();
        for (name, bytes) in got {
            let path = self.added.join(&name);
            if let Err(error) = std::fs::create_dir_all(&self.added).and_then(|()| std::fs::write(&path, &bytes)) {
                return Reply::error(500, &format!("Could not save it: {error}"));
            }
            files.push(FontFile { path, name, ext: ".woff2".into(), source: "added", size: bytes.len() as u64, modified_ms: 0 });
        }
        let mut names = Vec::new();
        self.changed(|read| {
            read.faces.retain(|face| !files.iter().any(|file| file.path == face.path));
            for file in &files {
                let (faces, _) = super::face::read_file(file);
                names.extend(faces.iter().map(|face| face.family.clone()));
                read.faces.extend(faces);
            }
        });
        if names.is_empty() {
            files.iter().for_each(|file| drop(std::fs::remove_file(&file.path)));
            return Reply::error(502, "The font arrived, but it could not be read.");
        }
        Reply::json(200, &json!({ "ok": true, "family": names[0] }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cannot_leave_the_folder() {
        assert!(safe_id("im-fell-english") && safe_id("0xproto"));
        for bad in ["", "..", "a/b", "a\\b", "A", "a_b", "-a", "a.ttf", "a%2f"] {
            assert!(!safe_id(bad), "{bad}");
        }
    }

    /// Goes to the real places, so only when asked: `cargo test -p scriptorium-core -- --ignored`.
    #[test]
    #[ignore = "needs the internet"]
    fn reaches_the_real_library() {
        let list = read_list().unwrap();
        assert!(list.len() > 1000);
        let folder = std::env::temp_dir().join(format!("scriptorium-library-{}", std::process::id()));
        let fonts = Fonts::new(&folder);
        *fonts.online.lock().unwrap() = Some(list.clone());
        fonts.changed(|_| ());
        // Joscelyn has no .ttf. The others are spread over the whole list.
        let some = list.iter().filter(|font| font["id"] == "joscelyn").chain(list.iter().step_by(list.len() / 40));
        let failed: Vec<String> = some.filter_map(|font| {
            let reply = fonts.add(&json!({ "id": font["id"] }));
            (reply.status != 200).then(|| format!("{}: {}", font["id"], String::from_utf8_lossy(&reply.body)))
        }).collect();
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(failed.is_empty(), "{failed:#?}");
    }

    #[test]
    fn the_page_gets_letters_and_where_they_are_from_but_no_icons() {
        let all = json!([
            { "id": "z-korean", "family": "Z Korean", "subsets": ["korean", "latin"], "defSubset": "korean", "category": "sans-serif", "type": "google", "variable": true },
            { "id": "khmer", "family": "khmer", "subsets": ["khmer"], "defSubset": "khmer", "category": "display", "type": "other", "variable": false },
            { "id": "bare", "family": "Bare", "defSubset": "latin", "category": "serif" },
            { "id": "signs", "family": "Signs", "defSubset": "latin", "category": "icons", "type": "google" },
            { "id": "../up", "family": "Up", "defSubset": "latin", "category": "serif", "type": "google" },
        ]);
        let fonts = for_the_page(all.as_array().unwrap());
        let of = |key: &str| fonts.iter().map(|font| font[key].clone()).collect::<Vec<_>>();
        assert_eq!(of("id"), ["bare", "khmer", "z-korean"]);
        assert_eq!(of("subset"), ["latin", "khmer", "latin"]);
        assert_eq!(of("from"), ["other", "other", "google"]);
        assert_eq!(of("variable"), [false, false, true]);
    }

    #[test]
    fn takes_the_nearest_weights_it_has() {
        let font = |weights: &str, styles: &str| faces(&serde_json::from_str(&format!("{{\"weights\":{weights},\"styles\":{styles}}}")).unwrap());
        assert_eq!(font("[400,500,600,700]", "[\"normal\"]"), [(400, "normal".into()), (700, "normal".into())]);
        assert_eq!(font("[900]", "[\"italic\",\"normal\"]"), [(900, "italic".into()), (900, "normal".into())]);
    }
}
