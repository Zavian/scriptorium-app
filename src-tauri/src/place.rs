//! The folder the work is in. It is the app's own data folder until another one is chosen, and
//! which one that is stays written down there. The work itself (the pages' own storage, settings
//! and added fonts) goes along; the zaes.dev key and Claude's door never leave the app's folder.

use serde_json::{json, Value};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PARTS: [&str; 2] = ["data", "webview"];
/// The browser makes these again by itself.
const SKIP: [&str; 6] = ["Cache", "Code Cache", "GPUCache", "GrShaderCache", "ShaderCache", "Crashpad"];
const DOOR: &str = "claude-door.json";

fn note(base: &Path) -> PathBuf {
    base.join("place.json")
}

/// Where the work is, and what is wrong when that is not where it was put.
pub fn find(base: &Path) -> (PathBuf, Option<String>) {
    let chosen = std::fs::read(note(base)).ok().and_then(|file| serde_json::from_slice::<Value>(&file).ok()).and_then(|note| note["folder"].as_str().map(PathBuf::from));
    match chosen {
        Some(folder) if folder.is_dir() => (folder, None),
        Some(folder) => (base.to_path_buf(), Some(format!("{} is not there, so this is not your latest work. Connect it and open Scriptorium again.", folder.display()))),
        None => (base.to_path_buf(), None),
    }
}

pub fn keep(base: &Path, folder: &Path) -> std::io::Result<()> {
    if folder == base {
        return std::fs::remove_file(note(base)).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) });
    }
    std::fs::write(note(base), format!("{:#}\n", json!({ "folder": folder })))
}

pub fn has_work(folder: &Path) -> bool {
    folder.join("webview").is_dir()
}

/// Whether the work can go to a folder.
pub fn check(folder: &Path, now: &Path) -> Result<(), String> {
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("That folder is not there".into());
    }
    let same = |a: &Path, b: &Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
    if same(folder, now) {
        return Err("Your work is in that folder already".into());
    }
    if folder.ancestors().any(|one| PARTS.iter().any(|part| same(one, &now.join(part)))) {
        return Err("That folder is inside the one your work is in now".into());
    }
    let test = folder.join(format!("scriptorium-test-{}", std::process::id()));
    std::fs::write(&test, "").and_then(|()| std::fs::remove_file(&test)).map_err(|error| format!("Nothing can be saved in that folder: {error}"))
}

/// Waits until the closed window has let go of its files.
pub fn wait_until_free(folder: &Path) -> bool {
    let lock = folder.join("webview/EBWebView/lockfile");
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(20) {
        match std::fs::OpenOptions::new().read(true).write(true).open(&lock) {
            Err(error) if error.kind() != ErrorKind::NotFound => std::thread::sleep(Duration::from_millis(100)),
            _ => return true,
        }
    }
    false
}

/// Copies the work. A part is only there under its own name when all of it is.
pub fn copy(from: &Path, to: &Path) -> std::io::Result<()> {
    let parts: Vec<_> = PARTS.iter().filter(|part| from.join(part).is_dir() && !to.join(part).exists()).collect();
    let half = |part: &str| to.join(format!("{part}.part"));
    let done = parts.iter().try_for_each(|part| {
        if half(part).exists() {
            std::fs::remove_dir_all(half(part))?;
        }
        copy_folder(&from.join(part), &half(part))
    });
    // The pages' storage last, because that is what `has_work` goes by.
    let done = done.and_then(|()| parts.iter().try_for_each(|part| std::fs::rename(half(part), to.join(part))));
    if done.is_err() {
        for part in &parts {
            let _ = std::fs::remove_dir_all(half(part));
        }
    }
    done
}

fn copy_folder(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if entry.file_type()?.is_dir() {
            if !SKIP.iter().any(|skip| name == *skip) {
                copy_folder(&entry.path(), &to.join(&name))?;
            }
        } else if name != DOOR && name != "lockfile" {
            std::fs::copy(entry.path(), to.join(&name))?;
        }
    }
    Ok(())
}

/// Windows' own window to choose a folder. None when it is closed without one.
#[cfg(windows)]
pub fn browse(owner: Option<isize>) -> Option<PathBuf> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
    // SAFETY: plain COM calls on a thread of their own; the name is copied before it is given back.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let pick = || -> windows::core::Result<PathBuf> {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
            dialog.Show(owner.map(|owner| HWND(owner as *mut _)))?;
            let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = name.to_string().map(PathBuf::from);
            CoTaskMemFree(Some(name.0 as *const _));
            Ok(path?)
        };
        let picked = pick().ok();
        CoUninitialize();
        picked
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_work_goes_along_and_the_old_one_stays() {
        let root = std::env::temp_dir().join(format!("scriptorium-place-{}", std::process::id()));
        let (base, other) = (root.join("base"), root.join("other"));
        for (file, text) in [("data/fonts/a.ttf", "font"), ("data/claude-door.json", "secret"), ("webview/EBWebView/Default/IndexedDB/1.log", "work"), ("webview/EBWebView/Default/Cache/big", "no"), (".secrets/key.txt", "key")] {
            let file = base.join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        std::fs::create_dir_all(&other).unwrap();
        assert_eq!(find(&base), (base.clone(), None));
        assert!(check(&base, &base).is_err() && check(&base.join("webview/EBWebView"), &base).is_err() && check(&root.join("none"), &base).is_err());
        check(&other, &base).unwrap();
        assert!(!has_work(&other) && wait_until_free(&base));
        copy(&base, &other).unwrap();
        assert!(has_work(&other) && other.join("data/fonts/a.ttf").is_file() && base.join("data/fonts/a.ttf").is_file());
        assert!(!other.join("data/claude-door.json").exists() && !other.join(".secrets").exists() && !other.join("webview/EBWebView/Default/Cache").exists() && !other.join("webview.part").exists());
        keep(&base, &other).unwrap();
        assert_eq!(find(&base), (other.clone(), None));
        std::fs::rename(&other, root.join("away")).unwrap();
        let (folder, wrong) = find(&base);
        assert!(folder == base && wrong.is_some());
        keep(&base, &base).unwrap();
        assert_eq!(find(&base), (base.clone(), None));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
