# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A desktop app for Windows whose screens are web pages in a Tauri window.)

## Users

One person: its author, a hobby game master preparing tabletop RPG sessions on their own Windows PCs. The job is to turn an idea or a flat battlemap into something finished for the table, faster than doing it in Photoshop. There are no other users to onboard.

## Product Purpose

Scriptorium replaces a slow Photoshop workflow for TTRPG prep. It holds three tools on equal footing, and none of them leads when they compete for a decision:

- **Handouts:** letters, notices and scrolls, exported as PNG.
- **Diorama:** cuts a flat battlemap into stacked layers for Tabletop Simulator.
- **Terrain:** raises a battlemap into one 3D model with outlines and brushes.

A font browser serves all of them.

This app is the desktop version of the earlier Scriptorium, which runs as a small local server with pages in a browser. Success is a finished handout or map with less manual work than the Photoshop route.

## Positioning

Built around how Tabletop Simulator really behaves: hole-free pieces, hard alpha, side colours sampled inside the edge, and a stack file its own in-game script reads.

## Operating Context

- Used at a desktop with mouse and keyboard, on large source images (the reference map is 3600 x 5040).
- Photoshop is the tool being replaced and the familiar reference for shortcuts.
- Output goes to Tabletop Simulator, by files or by upload plus a stack JSON.
- A detailed map is about 13 layers and 5 to 7 levels. A handout file can reach well over 100 layers.

## Capabilities and Constraints

- **Binding:** works without internet. Only uploading, and sending to other programs, may need more than this PC.
- **Binding:** one `.exe` with nothing to install, which can be copied to another PC and run.
- **Binding for the new UI:** the big icon at the top left that switches between tools stays. Everything else about the UI is replaced.
- **Binding for the new UI:** its parts are shared, so a change to one shows up everywhere it is used.
- Current practice, asked about and not chosen as binding: the preview matches the export, and files saved by the earlier version open here.
- Terminology: Scriptorium is the whole project. Heights are Tabletop Simulator units, 1:1.
- Decided order of work: the app itself (done), sending Terrain straight to Tabletop Simulator (done, and Diorama's 3D model too), then moving heavy work to Rust piece by piece, each piece checked against the earlier version.
- Decided: the new UI has the layout of direction A in `design/directions/` (the map fills the window) with the lettering and drawn icons of C on calm dark panels (the strong tool colour is only for what is selected, the main button and icons), and the side view of B in Terrain. Approved on 2026-12-29, at the slimmer 1920 x 1080 size (`m.mjs`).

## Evidence on Hand

- The earlier version's repository has a real battlemap, layers hand-cut from it and Tabletop Simulator screenshots, in `docs/diorama-reference/`.
- `design/directions/`: three UI directions, five screens each, with real renders of that map.
- No reviews, users or usage numbers exist. Do not make any up.

## Product Principles

1. Fast correction beats a cleverer first guess.
2. Never lose work, and say where it is saved.
3. Real use on a real map decides what comes next.
4. The three tools work the same way, so knowing one is knowing the others.
