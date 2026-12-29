//! What a project folder and the files in it may be called.
//!
//! Names are checked, never cleaned up: a name is either made only of allowed characters or it
//! is refused. The same rules are in web/js/diorama/export/export-names.js, so the page can say
//! so before it sends anything. These are the ones that count.

use regex::Regex;
use std::sync::LazyLock;

pub const PNG: &str = ".png";
pub const PROJECT: &str = ".diorama.json";
pub const STACK: &str = ".stack.json";
pub const MODEL: &str = ".glb";

static SEGMENT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A(?:[A-Za-z0-9_][A-Za-z0-9 ._-]*[A-Za-z0-9_]|[A-Za-z0-9_])\z").unwrap());
/// Names Windows keeps for devices, in every folder.
static RESERVED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\A(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|\z)").unwrap());

pub fn safe_segment(raw: &str) -> bool {
    raw.len() <= 80 && SEGMENT.is_match(raw) && !raw.contains("..") && !RESERVED.is_match(raw)
}

pub fn safe_file(raw: &str, extension: &str) -> bool {
    safe_segment(raw) && raw.len() > extension.len() && raw.to_ascii_lowercase().ends_with(extension)
}

/// A file's name without its own extension.
pub fn stem<'a>(name: &'a str, extension: &str) -> &'a str {
    &name[..name.len().saturating_sub(extension.len())]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_anything_that_could_leave_the_folder() {
        for bad in ["", "..", "a/b", "a\\b", "C:x", "a..b", ".a", "a.", " a", "a ", "con", "NUL.png", "com1", "a\0b", "a\n", "é", &"a".repeat(81)] {
            assert!(!safe_segment(bad), "{bad:?}");
        }
        for good in ["a", "tower 2", "Fleetbreaker_Castle", "a.b-c", "console", &"a".repeat(80)] {
            assert!(safe_segment(good), "{good:?}");
        }
    }

    #[test]
    fn a_file_has_its_own_extension_and_a_name() {
        assert!(safe_file("wall.PNG", PNG) && safe_file("x.diorama.json", PROJECT));
        assert!(!safe_file(".png", PNG) && !safe_file("x.json", PROJECT) && !safe_file("x.stack.json", PROJECT) && !safe_file("x.exe", PNG));
    }
}
