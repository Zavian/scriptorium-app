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
