# Where the project stands

Written on 29 December 2026, to carry on from on another PC. The code says what it does; this says why, and what is next.

## The story in short

1. Scriptorium began as a small local web app (Node, pages in a browser) with Handouts and Diorama. That is the older, private repository `scriptorium`. Its `CLAUDE.md` has 69 numbered decisions, and comments here that say "decision 47" mean that file.
2. A Diorama can become one 3D model, and out of that grew **Terrain**: raising a battlemap with outlines and brushes.
3. The older app was merged, and this one written: a real window, everything the Node server did now in Rust, and a completely new UI.
4. After that: sending to Tabletop Simulator, characters, free fonts, a way in for Claude, movement, right-click menus, own tooltips, uploading handouts, and a see-through top of the window.

## Decided, and why

- **Tauri and Rust, not Electron.** One small `.exe` with nothing to install. Heavy work moves to Rust piece by piece, each piece checked against the earlier result.
- **The pages have no port.** They talk to Rust over the app's own `scriptorium://` scheme, so no website can reach it.
- **Keys and the order of the bar are in `web/js/ui/bindings.js` and nowhere else.** Ask it for a letter (`keyOf`, `withKey`), never write one in a title or a menu. `actionOf(event)` says what a press is for, and gives nothing while something is being written. `tests/keys.js` types a sentence into a page with every letter in it bound to a tool.
- **The UI is one frame for all tools:** the picture fills the window and panels float over it. It came from three directions in `design/`: the layout of A, the lettering and icons of C, the side view of B. Dark calm panels; the strong colour of a tool is only for what is chosen, the main button and icons. Sized for 1920 x 1080.
- **The top of the window is ours** (`web/js/ui/window-bar.js`). The strip is `app-region: drag`, which makes it a real Windows title bar: dragging, double-click and right-click are Windows' own. `--bar` in `ui.css` is its height, and 0 in a browser.
- **Walls are a setting of an outline, not a second outline** (`web/js/terrain/rooms.js`). The `walls` tool only draws them (click, move, click: `hanging` in `terrain.js`). Select takes hold of walls and their ends, next to the points of the outline, and a click in a room picks it for its floor. A dividing wall has a `lean`, the side of its line that is inside (`leanLike` works it out from what it goes on from). One without it is from before that and stays in the middle. The height of an outline with walls is its floor, and `walls.high` how far the walls go up from there: how high one comes (`top` of a piece, `topOf` of an outline) is that above the floor beside it. A portal is a stretch in the `own` of a wall (`portal: true`): the heights leave it open, and `roomsOf` sees it as closed, so the rooms on both sides stay two. Maps from before counted the other way round, and `renewed` turns them over when they are opened, to look the same. The outline's own sides are walls, and dividing walls are lines that remember what each end leans on, so they follow when it moves. What is special about a piece of an outside wall is kept on the point it starts at (`own`, in parts of its length), so adding or deleting points takes it along. A room is not stored: rooms are what is left between the walls, and a floor is a height with a place in it.
- **Ground and walls are worked out apart** (`compose` in `web/js/terrain/field.js`), and the walls go on last. So an outline over a wall only shows on it when it is higher there or has `cut`. What is inside a walled outline belongs to it (`hallOf`, `takenAlong`): that is worked out from where the two are and never saved. Paint goes over everything and stays where it is.
- **Straightening is worked out in one place** (`web/js/terrain/straight.js`), for points, lines and guides alike. Guides are kept with the variables, outside the stack, so nothing that makes ground or a model sees them.
- **A variable that is off keeps the value it had** (`web/js/terrain/variables.js`), so everything linked to it stays put and stays linked. What it is set to meanwhile waits, and `meant` reads it. A group is only a name that some variables share: `placed` keeps those together, and the group is gone with the last of them.
- **Lists are put in order by `web/js/ui/drag-rows.js`**, by a grip, also with the arrow keys. The layer lists of the other two tools still have the older dragging of their own.
- **Minis on slopes:** a map in the game has to have a non-convex collider, and pieces tip over on even a small slope. A script on the map (`crates/core/src/tts-minis.lua`) keeps them upright.
- **Sending again replaces what is there**, in the same place, so trying things out does not fill the table.
- **Clicks go through a paper that covers the page.** It is picked in Layers, or under "Over the whole page" on the page's card.
- **Google Fonts come through Fontsource** (`crates/core/src/fonts/more.rs`), which has all of them in one list with no key. A free font is kept with the star under its name. One in eight has another name in its file, so adding one moves its star to what it is called on the PC (`freeIdOf` in `fonts-window.js`). Adding saves the files nearest to regular and bold, not every style its card counts.
- **The key for upload.zaes.dev is typed into the app** and kept in its data folder. It was never in a repository.

## Set up another PC

1. Install [Rust](https://rustup.rs) and the Visual Studio Build Tools with "Desktop development with C++".
2. `cargo build --release -p scriptorium`. The first time downloads the crates.
3. For the tests also: Node 22 or newer, and Chrome.

Work and settings are not in git. Save a project to a file and open it there, and type the zaes.dev key again (the cog).

## A new version

Raise `version` in `Cargo.toml`, commit, and push a tag with the same number (`git tag v0.2.0`, `git push origin v0.2.0`). `.github/workflows/release.yml` builds the app on GitHub and puts it under Releases, where the README's download link finds the latest.

To only use the app on another PC, download it there. Nothing has to be built.

## Tests

`cargo test --workspace` for the Rust side. The rest drive the screens in Chrome, against the same core on a port:

```
cargo build -p scriptorium-serve
target/debug/scriptorium-serve.exe D:/some/empty/folder 5195
```

Then, in another terminal (Git Bash):

```
export APP_ORIGIN=http://127.0.0.1:5195
export DIORAMA_URL=$APP_ORIGIN/diorama.html TERRAIN_URL=$APP_ORIGIN/terrain.html
export SELFTEST_URL=$APP_ORIGIN/dev/selftest.html APP_URL=$APP_ORIGIN/editor.html?fresh=1
export SCRIPTORIUM_DATA=D:/some/empty/folder
node tests/terrain.js
```

- `blend diorama handouts holes keys looking outlines relief right-click selftest shell start terrain textures ui`, and `mcp`, which opens the real app instead (`node tests/mcp.js <the exe>`, after a build).
- They can run side by side, but `relief` measures time and wants to be alone, and `diorama` and `terrain` take minutes.
- `diorama` compares with layers cut by hand. Copy `docs/diorama-reference/` of the older repository to `docs/diorama-reference/` in the test folder.
- `handouts` uses a stand-in for the free fonts. Start the server with the two addresses in `tests/lib/font-library.js`.
- To try the app without touching your own work, set `SCRIPTORIUM_HOME` to an empty folder first. `SCRIPTORIUM_HIDDEN=1` also keeps its window off the screen, which is how the tests open it (`tests/lib/app-env.js`).
- To see what the user sees: they turn on "Claude can look along" under File and settings, then `node tools/look.js`. `run` and `devtools` in the same script try things in the open window. It is their work, so change nothing they did not ask for.
- `app` opens a copy of the debug build (`cargo build -p scriptorium`, then `node tests/app.js`), with a stand-in for GitHub. It moves the work to another folder and installs an update. A debug build only looks for updates at `SCRIPTORIUM_UPDATES`.

## A new version

1. Raise `version` in `Cargo.toml` and run a build, so `Cargo.lock` has it too.
2. Write what is new in `CHANGELOG.md`, for the people who use it.
3. Push a tag like `v0.2.0`. GitHub builds it, and stops when the changelog or the version does not match. Every app that is open or started after that says so within the hour.

- The app only installs `scriptorium.exe` from this repository's releases, and only when it has the checksum GitHub gives. The file is not signed, so whoever can publish a release here can update everyone.
- Version 0.1.0 does not look for updates, so its users download once by hand.

## The folder with the work

`src-tauri/src/place.rs`. The pages' storage is WebView2's, which holds on to its folder as long as there is a window. So the window closes, the folder is copied, and a window opens on the new one; the app keeps running. `place.json` in the app's own folder says which folder it is. When that folder is away (a drive that is not connected) the app opens on its own folder and says so.

## Not tried yet

- A real upload to zaes.dev, and TTS opening a model from a link. It was tested against a copy of the service on the same PC and a stand-in for TTS. A debug build uploads to the address in `SCRIPTORIUM_ZAES`.
- Whether players on other PCs see what was sent, after an upload.
- Two copies of the app open at once.
- Windows' snap menu when resting on the maximise button. Dragging to an edge is Windows' own and should do the same.

## Next

- Heavy work to Rust, piece by piece.
- One copy of the app at a time: opening it again brings the open one forward.
- Open question: should a character also remember their paper, signature or wax seal?
- `docs/improve/` has what a critical look at the app found, and what is still weak.
