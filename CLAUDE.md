# Scriptorium, the app

A Windows desktop app (Tauri 2, Rust, plain ES modules) with three tools on equal footing: Terrain, Diorama, Handouts. Read `docs/handover.md` first in a new session: it has where things stand, what was decided and why, and how to build and test. `PRODUCT.md` is who it is for.

## Rules

- **One centralised component for each thing.** Buttons, sliders, windows, menus and tooltips come from `web/js/ui/` and `web/css/ui.css`. Change the part, not the place it is used. No colour is written outside `ui.css`.
- **The words in the app are short and plain.** Say what a thing does, never how it is built.
- **Comments say why**, and record traps. Every module opens with what it is for.
- **No npm packages, no build step** for `web`. New Rust crates need a reason.
- **Works offline.** Only uploading, and getting fonts, may use the internet.
- **Never lose work.** Every change is one undo step, and saving says where it saved.
- **The repository is public.** No keys, no personal details, no other people's art or fonts without their licence next to it.
- **Never stop a Scriptorium window you did not open.** To build over an open one, rename its `.exe` first.
- Check on the screen, in pictures, before calling something done. A passing test has been wrong here more than once.
