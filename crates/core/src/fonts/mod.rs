//! The fonts on this PC: found, read, sorted into kinds, and served to the pages.
//!
//! docs/font-pipeline.md in the first version explains the choices. This gives the same answers.

mod classify;
mod face;
mod families;
mod more;
mod sfnt;
mod woff2;

use crate::{now_iso, save_json, Reply};
use classify::{CATEGORIES, category_index};
use face::Face;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub struct Library {
    /// What the pages get, as text, because it is large and asked for often.
    pub json: Vec<u8>,
    families: Vec<Value>,
}

struct Read {
    faces: Vec<Face>,
    errors: Vec<Value>,
    sources: Vec<Value>,
    skipped: Vec<(String, usize)>,
    files: usize,
}

#[derive(Default)]
struct State {
    read: Option<Read>,
    library: Option<Arc<Library>>,
}

pub struct Fonts {
    overrides: PathBuf,
    /// Where fonts from the internet are kept.
    added: PathBuf,
    online: Mutex<Option<Vec<Value>>>,
    state: Mutex<State>,
}

pub struct FontFile {
    pub path: PathBuf,
    pub name: String,
    pub ext: String,
    pub source: &'static str,
    pub size: u64,
    pub modified_ms: i64,
}

fn family_key(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn why_skipped(ext: &str) -> String {
    match ext {
        ".fon" | ".fnt" => "legacy bitmap font (not an SFNT, not usable in a browser)".into(),
        ".compositefont" => "Windows font-linking descriptor, not a font".into(),
        ".ini" => "not a font".into(),
        ".pfb" => "Type 1 PostScript (no browser support)".into(),
        ".pfm" => "Type 1 metrics file, not a font".into(),
        _ => format!("unrecognised extension \"{ext}\""),
    }
}

fn scan(added: &Path) -> (Vec<FontFile>, Vec<Value>, Vec<(String, usize)>) {
    let windows = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("C:\\Windows"), PathBuf::from);
    let mut folders = vec![("system", "System fonts", windows.join("Fonts"))];
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        folders.push(("user", "User fonts", Path::new(&local).join("Microsoft\\Windows\\Fonts")));
    }
    if added.is_dir() {
        folders.push(("added", "Added in the app", added.to_path_buf()));
    }
    let (mut files, mut sources, mut skipped) = (Vec::new(), Vec::new(), Vec::<(String, usize)>::new());
    for (id, label, folder) in folders {
        let mut count = 0;
        let entries = std::fs::read_dir(&folder);
        let error = entries.as_ref().err().map(|error| format!("{error}: {}", folder.display()));
        for entry in entries.into_iter().flatten().flatten() {
            let Ok(info) = entry.metadata() else { continue };
            if !info.is_file() {
                continue;
            }
            let path = entry.path();
            let ext = path.extension().map(|ext| format!(".{}", ext.to_string_lossy().to_lowercase())).unwrap_or_default();
            // Windows does not install web fonts, so those are only looked for among our own.
            if ![".ttf", ".otf", ".ttc", ".otc"].contains(&ext.as_str()) && !(id == "added" && ext == ".woff2") {
                let why = why_skipped(&ext);
                match skipped.iter_mut().find(|(reason, _)| *reason == why) {
                    Some((_, count)) => *count += 1,
                    None => skipped.push((why, 1)),
                }
                continue;
            }
            let modified = info.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).unwrap_or_default();
            files.push(FontFile { name: entry.file_name().to_string_lossy().into_owned(), path, ext, source: id, size: info.len(), modified_ms: (modified.as_secs_f64() * 1000.0).round() as i64 });
            count += 1;
        }
        sources.push(json!({ "id": id, "label": label, "dir": folder.to_string_lossy(), "available": error.is_none(), "fileCount": count, "error": error }));
    }
    skipped.sort_by(|a, b| b.1.cmp(&a.1));
    let collator = families::collator(false);
    files.sort_by(|a, b| collator.compare(&a.path.to_string_lossy(), &b.path.to_string_lossy()));
    (files, sources, skipped)
}

/// Reads every font file, a few at a time.
fn read_all(added: &Path) -> Read {
    let (files, sources, skipped) = scan(added);
    let next = AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(files.len()));
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get().min(8));
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                while let Some((at, file)) = Some(next.fetch_add(1, Ordering::Relaxed)).and_then(|at| Some((at, files.get(at)?))) {
                    let read = face::read_file(file);
                    done.lock().unwrap().push((at, read));
                }
            });
        }
    });
    let mut done = done.into_inner().unwrap();
    done.sort_by_key(|(at, _)| *at);
    let mut read = Read { faces: Vec::new(), errors: Vec::new(), sources, skipped, files: files.len() };
    for (at, (faces, errors)) in done {
        read.faces.extend(faces);
        read.errors.extend(errors.into_iter().map(|message| json!({ "file": files[at].name, "message": message })));
    }
    read
}

fn count_by<'a>(ids: impl Iterator<Item = &'a str>, start: &[&str]) -> Value {
    let mut counts: Map<String, Value> = start.iter().map(|id| (id.to_string(), json!(0))).collect();
    for id in ids {
        let count = counts.entry(id).or_insert(json!(0));
        *count = json!(count.as_u64().unwrap_or(0) + 1);
    }
    Value::Object(counts)
}

impl Fonts {
    pub fn new(data: &Path) -> Fonts {
        Fonts { overrides: data.join("font-overrides.json"), added: data.join("fonts"), online: Mutex::default(), state: Mutex::default() }
    }

    /// Changes what was read without reading every font again.
    fn changed(&self, change: impl FnOnce(&mut Read)) {
        self.library(false);
        let mut state = self.state.lock().unwrap();
        state.library = None;
        if let Some(read) = &mut state.read {
            change(read);
        }
    }

    pub fn library(&self, refresh: bool) -> Arc<Library> {
        let mut state = self.state.lock().unwrap();
        if refresh {
            *state = State::default();
        }
        if let Some(library) = &state.library {
            return library.clone();
        }
        let started = Instant::now();
        let read = state.read.get_or_insert_with(|| read_all(&self.added));
        let library = Arc::new(self.build(read, started));
        state.library = Some(library.clone());
        library
    }

    fn overrides(&self) -> Map<String, Value> {
        let saved = std::fs::read(&self.overrides).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let Some(Value::Object(families)) = saved.map(|mut file| file["families"].take()) else { return Map::new() };
        families.into_iter().filter(|(_, value)| value["category"].as_str().is_some_and(|id| category_index(id).is_some())).collect()
    }

    fn build(&self, read: &Read, started: Instant) -> Library {
        let (mut families, duplicates) = families::group(&read.faces);
        let overrides = self.overrides();
        for family in &mut families {
            family["derived"] = json!({ "category": family["category"], "confidence": family["confidence"], "guessed": family["guessed"] });
            let own = overrides.get(&family_key(family["name"].as_str().unwrap_or("")));
            family["overridden"] = own.is_some().into();
            if let Some(own) = own {
                family["category"] = own["category"].clone();
                family["confidence"] = "manual".into();
                family["overrideNote"] = own["note"].clone();
            }
        }
        let ids: Vec<&str> = CATEGORIES.iter().map(|(id, ..)| *id).collect();
        let text = |key: &'static str| families.iter().map(move |family| family[key].as_str().unwrap_or(""));
        let count = |test: fn(&Value) -> bool| families.iter().filter(|family| test(family)).count();
        let stats = json!({
            "familyCount": families.len(),
            "faceCount": read.faces.len(),
            "byCategory": count_by(text("category"), &ids),
            "faceByCategory": count_by(read.faces.iter().map(|face| face.kind.category), &ids),
            "byConfidence": count_by(text("confidence"), &["high", "medium", "low", "manual"]),
            "bySource": count_by(read.faces.iter().map(|face| face.kind.source), &["panose", "familyClass", "name", "name-veto", "fixedPitch", "none"]),
            "overriddenFamilies": count(|f| f["overridden"] == true),
            "guessedFamilies": count(|f| f["guessed"] == true && f["overridden"] == false),
            "partiallyGuessedFamilies": count(|f| f["partiallyGuessed"] == true && f["guessed"] == false),
            "conflictedFamilies": count(|f| f["conflicted"] == true),
            "mixedFamilies": count(|f| f["mixedFaceCategories"] == true),
            "variableFamilies": count(|f| f["isVariable"] == true),
        });
        let categories: Vec<Value> = CATEGORIES.iter().map(|(id, label, description)| json!({ "id": id, "label": label, "description": description })).collect();
        let skipped: Vec<Value> = read.skipped.iter().map(|(reason, count)| json!({ "reason": reason, "count": count })).collect();
        let mut library = json!({
            "pipelineVersion": 5,
            "generatedAt": now_iso(),
            "durationMs": started.elapsed().as_millis() as u64,
            "categories": categories,
            "stats": stats,
            "scan": {
                "sources": read.sources,
                "filesFound": read.files,
                "filesParsed": read.files,
                "filesFromCache": 0,
                "filesSkipped": read.skipped.iter().map(|(_, count)| count).sum::<usize>(),
                "skippedReasons": skipped,
                "duplicateFacesDropped": duplicates,
                "errors": read.errors,
            },
        });
        library["families"] = Value::Array(families);
        let json = library.to_string().into_bytes();
        let Value::Array(families) = library["families"].take() else { unreachable!() };
        Library { json, families }
    }

    /// Files a family under another kind, or gives back what its own data says.
    pub fn set_override(&self, body: &Value) -> Reply {
        let name = body["family"].as_str().unwrap_or("").trim();
        if name.is_empty() {
            return Reply::error(400, "family is required");
        }
        let category = &body["category"];
        if !category.is_null() && category.as_str().and_then(category_index).is_none() {
            return Reply::error(400, "category must be null or one of the known ones");
        }
        let key = family_key(name);
        {
            let mut state = self.state.lock().unwrap();
            let mut overrides = self.overrides();
            if category.is_null() {
                overrides.shift_remove(&key);
            } else {
                overrides.insert(key.clone(), json!({ "category": category, "displayName": name, "setAt": now_iso() }));
            }
            overrides.sort_keys();
            let file = json!({ "$comment": "Fonts filed by hand under another kind. Keys are family names in lower case. Safe to edit while the app is closed.", "families": overrides });
            if let Err(error) = save_json(&self.overrides, &file) {
                return Reply::error(500, &format!("Could not save that: {error}"));
            }
            state.library = None;
        }
        let library = self.library(false);
        let family = library.families.iter().find(|family| family["id"] == key.as_str());
        Reply::json(200, &json!({ "ok": true, "family": family, "overrideCount": self.overrides().len() }))
    }

    pub fn file(&self, id: &str) -> Reply {
        self.library(false);
        let state = self.state.lock().unwrap();
        let faces: HashMap<&str, &Face> = state.read.iter().flat_map(|read| &read.faces).map(|face| (face.id.as_str(), face)).collect();
        let Some(face) = faces.get(id) else { return Reply::text(404, format!("Unknown face id: {id}")) };
        let kind = match face.ext.as_str() {
            ".woff2" => "font/woff2",
            ".otf" | ".otc" => "font/otf",
            _ => "font/ttf",
        };
        let (path, member) = (face.path.clone(), face.collection_index);
        drop(faces);
        drop(state);
        let bytes = match member {
            Some(member) => sfnt::extract(&path, member),
            None => std::fs::read(&path).map_err(|error| error.to_string()),
        };
        match bytes {
            Ok(body) => Reply { status: 200, headers: vec![("Content-Type", kind.into()), ("Cache-Control", "private, max-age=300".into())], body },
            Err(why) => Reply::text(500, why),
        }
    }
}
