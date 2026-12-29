# One UI for every tool

`ui.html` is a mock-up to click through. Nothing in it is wired up, and it is not agreed yet. Serve this repository's folder and open `/design/ui.html`.

## What there is now

- 7 stylesheets, 3,939 lines. 13 font sizes, 18 kinds of corners, 80 different gaps and paddings.
- The same thing is made more than once: rows with a slider (Terrain, Handouts, Diorama), number boxes (only Terrain's do sums), layer rows (Handouts, Diorama), choices next to each other (3 ways), on/off (a switch and 2 kinds of checkbox), pop-up windows (5).
- Terrain has its tools in a floating panel on the left. The other two have a rail on the left and panels on the right.

## The idea

- **One frame**: tools left, picture in the middle, settings of what is selected on the right with the list of layers under it. The view buttons are on the picture. A tool only says what goes in.
- **One of each part**: Button, IconButton, Number, Select, Segments, Switch, Colour, Section, Item, Menu. All number boxes do sums.
- **One list of values** at the top: row height, corners, text, spaces, colours. No part writes its own.
- Settings are in sections that close, with their value beside the name, instead of long pages and explaining text. Explanations are in tooltips.
- Terrain gets the list it never had: its outlines and paint, in order.
- Text on the canvas stays in one line at the bottom left.

## Still to draw

The colour picker, the font panel and font browser, the export window, start screens, brush settings (nothing selected), and Variables in number boxes.

## Characters (asked for on 2026-12-29, not built)

Save someone's writing in Handouts and use it again, because the same people write often. Drawn as `M-Characters` in `directions/`.

- Asked for: a character keeps the settings of their writing.
- Proposed, not agreed yet: that means font, size, spacing and ink. Characters are there in every project. Changing the writing of a character asks whether it is for them everywhere or only for this text.

## The windows and settings (drawn and approved on 2026-12-29)

Row W in `directions/lib.mjs`: brush settings, variables, sun and heights, 3D model, the two exports, colour picker, all fonts.

- Every number can use a variable: click the number to open the list. Not drawn: a number without one.
- Fonts is a full window inside Handouts, not a tool of its own, so the menu at the top left has three tools.
- Not drawn: settings of the other brushes, terraces, masks and effects, the menu behind the gear, messages when something goes wrong.

## Size (approved on 2026-12-29)

The first drawings were 1440 x 900 and far too big on a normal screen. The M screens are now drawn at 1920 x 1080, with the parts at three quarters: tool buttons 48 x 51, round buttons 36, main buttons 42 high, the card on the left 256 wide, text 12 to 14 and never under 12.

- `SLIM` in `directions/m.mjs` is the one number behind it. The app needs the same: one value every part is sized from, so it can be a setting.
- `m-1440.mjs` is the earlier, bigger version.
