# Fixes

The numbers are those in [findings.md](findings.md).

| | What changed | Where |
|---|---|---|
| F1, P2 | "Send to TTS" in Terrain and in the 3D model window. Again replaces the one on the table, in its place. It says that only you see it until you upload it. | `crates/core/src/tts.rs`, `web/js/ui/send-button.js` |
| F2 | An outline inside a new one stands on it. "Stand it on..." (A) puts one on any face you click. | `web/js/terrain/field.js`, `areas.js` |
| F3 | Variables have the button, key 0. Detect is out of the bar. | `web/js/terrain/terrain.js` |
| F4 | Each card shows your work as you left it. | `web/js/ui/recent.js`, `web/js/start.js` |
| U1 | Fonts and their settings are one column on the left. Layers and pages stay right. The list takes the full height while you try fonts. | `web/js/handouts/`, `web/css/handouts.css` |
| U2, U3, U4 | Lines can be clicked, what is under the pointer lights up, the cursor follows it, and a drag over empty ground selects a box. | `web/js/terrain/areas.js` |
| U5 | Pointing at it says "Load a map first". | `enable` in `web/js/ui/parts.js` |
| U6 | "Took back: move page". Pointing at the arrows says what they would do. | `setHistory` in `web/js/ui/frame.js` |
| V1 | Text keeps its old font until the new one is ready. | `web/js/render/text-layout.js` |
| V2 | See below. | `web/css/motion.css`, `web/js/ui/motion.js` |
| V3 | Wider tiles. | `web/css/ui.css` |
| V4 | The sign of the tool over the words. | `web/js/ui/frame.js` |
| V5 | The same font. | `web/js/render/scene.js` |
| W1, W2, W3 | Reworded. | throughout |
| P1 | It is called "Width", and explains itself. | `web/js/diorama/ui/preview-3d.js` |

## What moves, and why

- **The view glides** when a button or key takes it somewhere, so you keep your bearings.
  Dragging and the wheel are still direct, and stop a glide.
- **Ground rises** when it is made or undone in one go. Painting is not delayed.
- **Panels, menus and windows arrive** from where they belong, in a quarter of a second.
- **Buttons give a little** when pressed, and a chosen tool hops.
- **The three signs** do what their tool does: hills rise, layers come apart, a page turns.
- **Changing tool** crosses over instead of flashing.

The right-click menu does not move, because those in Windows do not. With "Animation
effects" off in Windows nothing moves. The tests run that way, apart from the checks that
are about moving.
