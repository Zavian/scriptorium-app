<p align="center"><img src="docs/images/banner.jpg" alt="Scriptorium: handouts, dioramas and 3D maps for your tabletop RPG table"></p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-10%20and%2011-b7a4ff?style=flat-square&labelColor=15181d" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/Rust%20%2B%20Tauri-b9e05a?style=flat-square" alt="Rust and Tauri">
  <img src="https://img.shields.io/badge/works-offline-f0b53f?style=flat-square&labelColor=15181d" alt="Works offline">
  <img src="https://img.shields.io/badge/made%20for-Tabletop%20Simulator-6fa886?style=flat-square&labelColor=15181d" alt="Made for Tabletop Simulator">
</p>

**Scriptorium** is a desktop app for game masters. It turns an idea, or a flat battlemap, into something you can put on the table, in three tools that work the same way. One `.exe`, nothing to install, and your work stays on your PC.

<table>
  <tr>
    <td width="33%" valign="top"><h3>⛰️ Terrain</h3>Raise a battlemap into one 3D map, with walls, roofs, stairs and hills.</td>
    <td width="33%" valign="top"><h3>🧩 Diorama</h3>Cut a battlemap into layers that stack up into a diorama.</td>
    <td width="33%" valign="top"><h3>📜 Handouts</h3>Make letters, notices and wanted posters on real-looking paper.</td>
  </tr>
</table>

## Download

**[Download scriptorium.exe](https://github.com/Zavian/scriptorium-app/releases/latest/download/scriptorium.exe)** and open it. There is nothing to install, on Windows 10 or 11.

Windows may warn you the first time, because the app is not signed: choose "More info", then "Run anyway". GitHub builds the file from the code you see here.

## Terrain

<img src="docs/images/terrain.jpg" alt="A castle raised out of a flat battlemap, with battlements, roofs and stone walls">

- **Draw round it, pull it up.** Outlines snap to the lines of the map, and an arrow sets how high they stand.
- **Walls and rooms** in one outline: click from wall to wall to divide it, take a piece out for a doorway, give each room its own floor, and draw platforms, pits and stairs in it.
- **Straight lines without effort.** Points and sides snap level, to angles and to guides you draw yourself.
- **Ramps, stairs, roofs and battlements** are one click on an outline.
- **Brushes** for hills, cliffs and everything that is not straight, and an eraser that gives the outline back.
- **Walls in rock, stone blocks or plain**, in the colours of your own map.
- **Variables**: name a height once, use it all over the map, and change it in one place.

## Diorama

<img src="docs/images/diorama.jpg" alt="The same battlemap cut into seven layers">

- **Detect** finds an area from a click or a rough loop, and its points snap to the ink.
- **Heights, holes and terraces.** Layers can sit on each other, and one with a hole is exported in pieces that Tabletop Simulator can use.
- **See it in 3D** before you export anything.

<img src="docs/images/diorama-3d.jpg" alt="Those layers stacked up in 3D">

## Handouts

<img src="docs/images/handouts.jpg" alt="A burnt wanted poster and a folded letter with a cup ring on it">

- **Try fonts on your own words**, with every font on your PC and, if you like, all of [Google Fonts](https://fonts.google.com) and more free ones, through [Fontsource](https://fontsource.org).
- **Paper, folds, stains and burns**, and a brush that wears the ink away.
- **Characters** remember how somebody writes, so their next letter looks like their last one.
- **The same words in another look**, for a clean copy next to the handwritten one.

## Straight to Tabletop Simulator

**Send to TTS** puts a terrain, a 3D diorama or a handout on the table of the game that is open on your PC. Send it again and it is replaced where it lies. Minis stand upright on slopes, too. **Size it by tiles** finds the tiles on your map and makes one of them a square of your table.

It asks which way:

- **Local copy**: the file stays on your PC and only you see it. You can still upload it in the game later (Modding, Cloud Manager).
- **Upload to zaes.dev**: your players see it too. Sending again replaces the version that was there. This needs your own key for upload.zaes.dev (the cog, "zaes.dev key"), which the app keeps in its own data folder.

## Let Claude help

Claude can add and change pages in Handouts, look at them, save characters and export pictures, with the app open in front of you. Every change is one <kbd>Ctrl</kbd>+<kbd>Z</kbd>. Add it to Claude Code once, with the full path to the app:

```
claude mcp add --scope user scriptorium -- "D:\path\to\scriptorium.exe" --mcp
```

It works on your PC only, and no website can use it.

Something looks off, in any of the tools? Turn on **Claude can look along** under File and settings. Claude then sees the window as you have it and what went wrong in it, and can try things out in it. It stays off until you turn it on.

## Build it

You need Windows, [Rust](https://rustup.rs) and Microsoft's C++ build tools ("Desktop development with C++").

```
git clone https://github.com/Zavian/scriptorium-app
cd scriptorium-app
cargo build --release -p scriptorium
```

The app is then `target/release/scriptorium.exe`. You can copy it anywhere. It uses WebView2, which is part of Windows 11 and comes with the updates of Windows 10.

## Where your work is kept

| | |
|---|---|
| Layers and models you save | `Documents\Scriptorium\exports`, until you choose another folder |
| Settings, fonts you added, work in progress | the app's own data folder, `dev.scriptorium.app` |

Work, settings and fonts can go to a folder of your own: **File and settings**, then **Where your work is kept**. It is copied there while the app is open, and the old folder keeps its copy. Layers and models are then saved in `exports` in that folder. Your zaes.dev key stays in the app's own folder.

## New versions

The app tells you when there is one, shows what is in it, and installs it when you press the button. [CHANGELOG.md](CHANGELOG.md) has all of them.

Only uploading, getting more fonts and new versions need the internet.

## How it is put together

| | |
|---|---|
| `src-tauri` | the window, and the way in for Claude |
| `crates/core` | fonts, saving, exporting, uploading and talking to the game, in Rust |
| `web` | the screens: plain JavaScript modules, with no framework and no build step |
| `crates/serve` | the same core on a local port, for the tests |
| `tests` | the tests, which drive the real screens in Chrome |
| `docs` | [where the project stands and why](docs/handover.md) |

## Thanks to

[Tauri](https://tauri.app), [Fontsource](https://fontsource.org), and [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) by Mathieu Triay, the letters of the app (SIL Open Font License).

The castle on every picture here is a hand-drawn map by the author. Scriptorium is not made by or connected to Berserk Games, who make Tabletop Simulator.
