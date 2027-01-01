use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn git(args: &[&str]) -> Option<String> {
    let done = Command::new("git").args(args).output().ok().filter(|done| done.status.success())?;
    Some(String::from_utf8_lossy(&done.stdout).trim().to_string())
}

/// Which build this is, for who reports something: the commit, a + when files were changed
/// since, and when it was made. Two builds of one version differ in it.
fn build() -> String {
    let commit = git(&["rev-parse", "--short=7", "HEAD"]).unwrap_or_else(|| "unknown".into());
    let changed = git(&["status", "--porcelain", "--untracked-files=no"]).is_some_and(|files| !files.is_empty());
    let minutes = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs() / 60);
    // The date of a day number, without a crate for it (Howard Hinnant's civil_from_days).
    let day = minutes / 1440 + 719_468;
    let (era, of_era) = (day / 146_097, day % 146_097);
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let march = (5 * of_year + 2) / 153;
    let (date, month) = (of_year - (153 * march + 2) / 5 + 1, if march < 10 { march + 3 } else { march - 9 });
    let year = year + era * 400 + u64::from(month < 3);
    format!("{commit}{}, {year}-{month:02}-{date:02} {:02}:{:02} UTC", if changed { "+" } else { "" }, minutes / 60 % 24, minutes % 60)
}

// Without the paper textures the app would build fine and then have no paper, so stop here instead.
fn main() {
    let papers = std::path::Path::new("../../web/assets/papers");
    // The pages are inside the app. On its own, cargo sees a changed file but not a new one.
    println!("cargo:rerun-if-changed=../../web");
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=../../.git/logs/HEAD");
    println!("cargo:rustc-env=SCRIPTORIUM_BUILD={}", build());
    let manifest = std::fs::read_to_string(papers.join("manifest.json")).expect("web/assets/papers/manifest.json");
    for file in manifest.split('"').filter(|word| word.ends_with(".png")) {
        let name = file.rsplit('/').next().unwrap();
        assert!(papers.join(name).exists(), "The texture {name} is missing.");
    }
}
