// The paper textures are made by a script and are not in git. Without them the app would
// build fine and then have no paper, so stop here instead.
fn main() {
    let papers = std::path::Path::new("../../web/assets/papers");
    println!("cargo:rerun-if-changed=../../web/assets/papers/manifest.json");
    let manifest = std::fs::read_to_string(papers.join("manifest.json")).expect("web/assets/papers/manifest.json");
    for file in manifest.split('"').filter(|word| word.ends_with(".png")) {
        let name = file.rsplit('/').next().unwrap();
        assert!(papers.join(name).exists(), "The texture {name} is missing. See \"Textures\" in README.md.");
    }
}
