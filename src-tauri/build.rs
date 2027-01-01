fn main() {
    // A chat for the one who makes the app. Its folder is in .gitignore: without the folder there
    // is no chat in the build, and no setting that would put it there.
    println!("cargo::rustc-check-cfg=cfg(chat)");
    println!("cargo::rerun-if-changed=chat");
    if std::path::Path::new("chat/chat.rs").exists() {
        println!("cargo::rustc-cfg=chat");
    }
    tauri_build::build()
}
