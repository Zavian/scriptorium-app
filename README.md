# Scriptorium, the app

The desktop version of [Scriptorium](https://github.com/Zavian/scriptorium): tools for making tabletop RPG handouts, dioramas and terrain. One `.exe`, no server to start, no port.

- `crates/core`: everything the old Node server did (fonts, saving, exporting, uploading), in Rust.
- `src-tauri`: the window. It passes what the pages ask for to `core`.
- `crates/serve`: the same `core` on a local port, only for running the old browser tests against it.
- `web`: the screens. A copy of today's, until the new UI in `design/` replaces them.

## Build

```
cargo build --release
```

This needs Rust and Microsoft's C++ build tools. The app is then `target/release/scriptorium.exe`.

## Textures

The big paper pictures are not in git. Make them once in a clone of the old repository with `node server/tools/make-textures.js`, then copy its `web/assets/papers/*.png` to the same folder here. The build stops if one is missing.

## Where things are kept

- Exports: `Documents\Scriptorium\exports`, until another folder is chosen in the app.
- Settings and unsaved work: the app's own data folder, `dev.scriptorium.app`.
- Set `SCRIPTORIUM_HOME` to a folder to keep all of it there instead, for trying things out.

Work kept in the browser by the old version does not move over by itself. Save it to a file there and open that here.

## Tests

- `cargo test -p scriptorium-core`
- The old suites: run `scriptorium-serve <clone of the old repository> <port>`, and point them at it with `DIORAMA_URL`, `TERRAIN_URL`, `SELFTEST_URL`, `APP_ORIGIN` and `APP_URL`.
