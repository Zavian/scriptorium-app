//! New versions. They come from this project's releases on GitHub, which also say what is new
//! and give the checksum of the file. What was new in this version and before is in the app.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const RELEASES: &str = "https://api.github.com/repos/Zavian/scriptorium-app/releases";
const DOWNLOADS: &str = "https://github.com/Zavian/scriptorium-app/releases/download/";
const FILE: &str = "scriptorium.exe";
const CHANGES: &str = include_str!("../../../CHANGELOG.md");
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Which build of it, from build.rs.
pub const BUILD: &str = env!("SCRIPTORIUM_BUILD");
const MAX_BYTES: u64 = 300 * 1024 * 1024;
/// Every page asks, and GitHub answers only so often.
const KEEP: Duration = Duration::from_secs(3600);
const KEEP_FAILED: Duration = Duration::from_secs(300);

/// Where to look and where a file may come from. A build for testing asks nobody unless it is
/// given a stand-in; the real app cannot be pointed elsewhere.
fn source() -> Option<(String, String)> {
    if cfg!(debug_assertions) {
        return std::env::var("SCRIPTORIUM_UPDATES").ok().map(|url| (format!("{url}/releases"), url));
    }
    Some((RELEASES.into(), DOWNLOADS.into()))
}

type Number = (u32, u32, u32);

fn number(tag: &str) -> Option<Number> {
    let mut parts = tag.trim().trim_start_matches('v').split('.').map(|part| part.parse().ok());
    let found = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(found)
}

struct Found {
    number: Number,
    news: Value,
    file: Value,
}

/// The versions newer than `than`, the newest first.
fn newer(releases: &Value, than: Number) -> Vec<Found> {
    let ready = |one: &&Value| one["draft"] != true && one["prerelease"] != true;
    let mut found: Vec<Found> = releases.as_array().into_iter().flatten().filter(ready).filter_map(|one| {
        let number = number(one["tag_name"].as_str()?).filter(|number| *number > than)?;
        let file = one["assets"].as_array()?.iter().find(|file| file["name"] == FILE)?.clone();
        let date = one["published_at"].as_str().unwrap_or_default().split('T').next().unwrap_or_default();
        let news = json!({ "version": format!("{}.{}.{}", number.0, number.1, number.2), "date": date, "text": one["body"].as_str().unwrap_or_default() });
        Some(Found { number, news, file })
    }).collect();
    found.sort_by_key(|one| std::cmp::Reverse(one.number));
    found
}

fn fetch(url: &str, seconds: u64) -> Result<Vec<u8>, String> {
    let mut answer = crate::net::agent(seconds).get(url).call().map_err(|error| format!("GitHub could not be reached: {error}"))?;
    answer.body_mut().with_config().limit(MAX_BYTES).read_to_vec().map_err(|error| format!("The download stopped: {error}"))
}

fn ask(url: &str) -> Result<Vec<Found>, String> {
    let releases = serde_json::from_slice(&fetch(url, 20)?).map_err(|_| "GitHub gave no list of versions".to_string())?;
    Ok(newer(&releases, number(VERSION).expect("our own version is a number")))
}

#[derive(Default)]
pub struct Updates {
    seen: Mutex<Option<(Instant, Duration, Value)>>,
}

impl Updates {
    pub fn look(&self, fresh: bool) -> Value {
        let mut seen = self.seen.lock().unwrap();
        if let Some((when, keep, answer)) = seen.as_ref() {
            if !fresh && when.elapsed() < *keep {
                return answer.clone();
            }
        }
        let found = source().map(|(list, _)| ask(&list));
        let mut answer = json!({ "version": VERSION, "build": BUILD, "changes": CHANGES, "looks": found.is_some(), "news": [] });
        let keep = match found {
            Some(Err(why)) => {
                answer["error"] = why.into();
                KEEP_FAILED
            }
            Some(Ok(found)) => {
                answer["news"] = found.into_iter().map(|one| one.news).collect();
                KEEP
            }
            None => KEEP,
        };
        *seen = Some((Instant::now(), keep, answer.clone()));
        answer
    }

    pub fn install(&self, exe: &Path) -> Result<String, String> {
        let (list, from) = source().ok_or("This build does not update itself")?;
        let newest = ask(&list)?.into_iter().next().ok_or("This is the newest version already")?;
        let url = newest.file["browser_download_url"].as_str().filter(|url| url.starts_with(&from)).ok_or("The download is not where it should be")?;
        let sum = newest.file["digest"].as_str().and_then(|digest| digest.strip_prefix("sha256:")).ok_or("GitHub gave no checksum, so the download cannot be checked")?;
        put(exe, &fetch(url, 900)?, sum)?;
        Ok(newest.news["version"].as_str().unwrap_or_default().to_string())
    }
}

fn beside(exe: &Path, end: &str) -> PathBuf {
    let mut name = exe.file_name().unwrap_or_default().to_os_string();
    name.push(end);
    exe.with_file_name(name)
}

/// Windows does not let a running program be written over, but it can be renamed.
fn put(exe: &Path, bytes: &[u8], sum: &str) -> Result<(), String> {
    let got: String = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    if !got.eq_ignore_ascii_case(sum) || !bytes.starts_with(b"MZ") {
        return Err("The download came in damaged, so nothing was changed. Try again".into());
    }
    let new = beside(exe, ".new");
    let old = beside(exe, &format!(".old-{}", std::time::UNIX_EPOCH.elapsed().unwrap_or_default().as_secs()));
    let why = |error: std::io::Error| format!("The new version could not be put in {}: {error}", exe.parent().unwrap_or(exe).display());
    std::fs::write(&new, bytes).map_err(why)?;
    std::fs::rename(exe, &old).map_err(why)?;
    std::fs::rename(&new, exe).map_err(|error| {
        let _ = std::fs::rename(&old, exe);
        why(error)
    })
}

/// Takes away the versions that were replaced. One that still runs stays until next time.
pub fn clean(exe: &Path) {
    let (Some(folder), Some(name)) = (exe.parent(), exe.file_name().and_then(|name| name.to_str())) else { return };
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let file = entry.file_name();
        let rest = file.to_str().and_then(|file| file.strip_prefix(name));
        if rest.and_then(|rest| rest.strip_prefix(".old-")).is_some_and(|when| !when.is_empty() && when.bytes().all(|byte| byte.is_ascii_digit())) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_is_newer() {
        let one = |tag: &str, more: Value| {
            let mut release = json!({ "tag_name": tag, "published_at": "2027-01-02T10:00:00Z", "body": "text", "assets": [{ "name": FILE }] });
            release.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            release
        };
        let list = json!([one("v0.9.0", json!({})), one("v0.10.0", json!({})), one("v0.8.0", json!({})), one("v2.0.0", json!({ "draft": true })), one("v3.0.0", json!({ "prerelease": true })), one("v4.0.0", json!({ "assets": [] })), one("latest", json!({}))]);
        let found: Vec<_> = newer(&list, (0, 8, 0)).into_iter().map(|one| one.news["version"].as_str().unwrap().to_string()).collect();
        assert_eq!(found, ["0.10.0", "0.9.0"]);
        assert_eq!(newer(&list, (0, 10, 0)).len(), 0);
        assert_eq!(newer(&json!({ "message": "rate limit" }), (0, 1, 0)).len(), 0);
        assert!(number("1.2").is_none() && number("1.2.3.4").is_none() && number("v1.2.x").is_none());
    }

    #[test]
    fn the_changelog_has_this_version() {
        assert!(CHANGES.lines().any(|line| line.starts_with(&format!("## {VERSION} "))), "CHANGELOG.md says nothing about {VERSION}");
    }

    #[test]
    fn replaces_the_program_only_with_what_was_meant() {
        let folder = std::env::temp_dir().join(format!("scriptorium-update-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let exe = folder.join("my app.exe");
        std::fs::write(&exe, "MZ one").unwrap();
        std::fs::write(folder.join("my app.exe.old-notes.txt"), "mine").unwrap();
        let sum: String = Sha256::digest(b"MZ two").iter().map(|byte| format!("{byte:02x}")).collect();
        assert!(put(&exe, b"MZ tw", &sum).is_err());
        assert_eq!(std::fs::read(&exe).unwrap(), b"MZ one");
        put(&exe, b"MZ two", &sum).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"MZ two");
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 3);
        clean(&exe);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 2);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
