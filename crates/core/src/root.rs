//! Which folder exports go to, and opening it.
//!
//! A chosen folder has to be exactly what Windows would make of it, has to exist already, and
//! may not be, hold or sit inside a system folder or one of the app's own. Opening a folder
//! never takes a path from a page, only the name of a project.

use crate::now_iso;
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::sync::RwLock;

pub struct ExportRoot {
    default: PathBuf,
    config: PathBuf,
    own: Vec<PathBuf>,
    chosen: RwLock<Option<PathBuf>>,
}

const FORBIDDEN: &str = "*?\"<>|&^%!";

fn forbidden(path: &str) -> bool {
    path.chars().any(|c| c.is_control() || FORBIDDEN.contains(c))
}

fn fold(path: &Path) -> Vec<String> {
    path.components().map(|part| part.as_os_str().to_string_lossy().to_lowercase()).collect()
}

fn within(outer: &Path, inner: &Path) -> bool {
    fold(inner).starts_with(&fold(outer))
}

/// The path as Windows reads it: one separator, no `.` or `..`, no dot or space at the end of a name.
fn resolved(raw: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in raw.split(['\\', '/']).skip(1) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part.trim_end_matches(['.', ' '])),
        }
    }
    format!("{}\\{}", &raw[..2], parts.join("\\"))
}

impl ExportRoot {
    pub fn load(default: PathBuf, config: PathBuf, own: Vec<PathBuf>) -> Self {
        let root = ExportRoot { default, config, own, chosen: RwLock::new(None) };
        let saved = std::fs::read(&root.config).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        if let Some(path) = saved.as_ref().and_then(|file| file["root"].as_str()) {
            match root.check(path) {
                Ok(path) => *root.chosen.write().unwrap() = Some(path),
                Err(why) => eprintln!("[diorama] the saved export folder is no longer acceptable ({why}), using {}", root.default.display()),
            }
        }
        root
    }

    pub fn current(&self) -> PathBuf {
        self.chosen.read().unwrap().clone().unwrap_or_else(|| self.default.clone())
    }

    pub fn describe(&self) -> Value {
        let current = self.current();
        json!({ "ok": true, "root": current.to_string_lossy(), "defaultRoot": self.default.to_string_lossy(), "isDefault": current == self.default })
    }

    pub fn check(&self, raw: &str) -> Result<PathBuf, String> {
        if raw.trim().is_empty() {
            return Err("Give a folder path.".into());
        }
        if raw.encode_utf16().count() > 240 {
            return Err("At most 240 characters.".into());
        }
        if forbidden(raw) {
            return Err("That path contains one of the characters this tool will not accept — * ? \" < > | & ^ % ! — so pick a folder without them.".into());
        }
        if raw.starts_with("\\\\") || raw.starts_with("//") {
            return Err("Network paths are not accepted — use a local folder.".into());
        }
        let bytes = raw.as_bytes();
        let on_a_drive = bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/');
        if !on_a_drive {
            return Err("Give the full path, starting with a drive letter (for example D:\\maps\\dioramas).".into());
        }
        let exact = resolved(raw);
        if exact != raw {
            return Err(format!("Give the folder's exact path with no “..”, no trailing separator and no repeated separators. This tool reads that as “{exact}”, and will not guess."));
        }
        let path = PathBuf::from(raw);
        if !path.components().any(|part| matches!(part, Component::Normal(_))) {
            return Err("Pick a folder inside the drive, not the drive itself.".into());
        }
        let system = ["SystemRoot", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "LOCALAPPDATA", "APPDATA"];
        let system = system.iter().filter_map(std::env::var_os).map(PathBuf::from);
        let home = std::env::var_os("USERPROFILE").map(|home| Path::new(&home).join("AppData"));
        for denied in system.chain(home).chain(self.own.iter().cloned()) {
            if within(&denied, &path) || within(&path, &denied) {
                return Err(format!("That folder is too close to “{}” — pick somewhere that is only for your maps.", denied.display()));
            }
        }
        match std::fs::metadata(&path) {
            Ok(info) if info.is_dir() => Ok(path),
            Ok(_) => Err("That path is a file, not a folder.".into()),
            Err(_) => Err("That folder does not exist yet. Make it first, then pick it.".into()),
        }
    }

    pub fn set(&self, raw: Option<&str>) -> Result<(), String> {
        let path = raw.map(|raw| self.check(raw)).transpose()?;
        let body = json!({
            "_comment": "Where the diorama maker writes its files. null is the default folder. Checked again at every start: an unacceptable folder here is not used.",
            "root": path.as_ref().map(|path| path.to_string_lossy()),
            "setAt": now_iso(),
        });
        crate::save_json(&self.config, &body).map_err(|error| format!("could not save that choice: {error}"))?;
        *self.chosen.write().unwrap() = path;
        Ok(())
    }

    /// The folder of a project, or the export folder itself while the project has none.
    pub fn open(&self, project: Option<&str>) -> Result<PathBuf, String> {
        let root = self.current();
        let folder = project.filter(|name| crate::names::safe_segment(name)).map(|name| root.join(name)).filter(|folder| folder.is_dir());
        let folder = folder.unwrap_or(root);
        if forbidden(&folder.to_string_lossy()) {
            return Err("That path cannot be opened safely".into());
        }
        if !folder.is_dir() {
            return Err("That folder does not exist".into());
        }
        if std::env::var("SCRIPTORIUM_NO_OPEN").as_deref() != Ok("1") {
            show(&folder).map_err(|error| error.to_string())?;
        }
        Ok(folder)
    }
}

/// `start`, not explorer.exe, so it opens in whatever file manager is the default.
#[cfg(windows)]
fn show(folder: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("cmd").raw_arg(format!("/d /c start \"\" \"{}\"", folder.display())).creation_flags(NO_WINDOW).spawn().map(|_| ())
}

#[cfg(not(windows))]
fn show(folder: &Path) -> std::io::Result<()> {
    std::process::Command::new("xdg-open").arg(folder).spawn().map(|_| ())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_existing_folder_is_accepted() {
        let here = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = ExportRoot { default: here.join("exports"), config: here.join("none.json"), own: vec![here.join("src")], chosen: RwLock::new(None) };
        let ok = here.join("tests-folder-that-is-not-there");
        assert!(root.check(&ok.to_string_lossy()).unwrap_err().contains("does not exist"));
        let h = here.to_string_lossy().into_owned();
        for bad in ["", "x", "D:", "D:\\", "D:x", "\\\\pc\\share", "D:/a/b", "D:\\a\\..\\b", "D:\\a\\", "D:\\a\\\\b", "D:\\a.", "D:\\a ", "D:\\a&b", "C:\\Windows", "c:\\windows\\Temp", "C:\\", &h, &format!("{h}\\src"), &format!("{h}\\SRC\\fonts")] {
            assert!(root.check(bad).is_err(), "{bad:?}");
        }
    }
}
