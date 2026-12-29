# The texture library

Everything the **+ Paper & wear** button offers. Served straight out of `web/`,
so these are at `/assets/papers/…` in the browser.

## Two kinds, and the difference matters

| | **Papers** | **Overlays** |
|---|---|---|
| what it is | the surface the handout is made of | wear and damage done to it |
| where it sits | bottom of the stack, under the ink | top of the stack, over the ink |
| its frame | the whole page, always | wherever you put it, any size, any angle |
| transparency | opaque | transparent outside the mark |
| typical blend | `multiply` | `multiply` for stains, `hard-light` for creases |

The point of the split is the frame row. One crease file dropped on a page three
times at three angles is three different creases; as a full-page paper it would
be one, for ever. The reasoning is in `CLAUDE.md` decision 37.

> The folder is still called `papers/` even though half of what is in it is not
> paper. That is deliberate — the manifest, the docs and the asset id of every
> texture in every autosaved document refer to this path, and renaming it would
> be churn across all of them to buy a tidier word.

## Adding one

1. Drop the PNG or JPEG in this folder.
2. Add an entry to `manifest.json`, under `papers` or under `overlays`.

That is the whole procedure — **no code change**, and nothing to rebuild. The
picker reads the manifest at open time, and `manifest.json` documents every
field in its own `_comment`.

A thumbnail in `thumbs/` is optional: the picker looks for `thumbs/<file>` and
falls back to the full texture when it is not there.

### Give it sensible defaults, and judge them AFTER they are applied

A texture inserted at Normal and 100% simply covers the page and is useless, so
the manifest carries a blend mode and an opacity *per texture*. The right
numbers are not shared between textures and they are not obvious:

- A **stain** only ever darkens paper — coffee, ink, water, char. Those are
  `multiply` with a coloured mark.
- A **crease** is a lighting effect: one side of the fold is in shadow and the
  other catches the light. `multiply` cannot lighten at all, and `overlay` and
  `soft-light` both compress badly on a near-white page. Those are `hard-light`
  with a part-transparent mark, where the alpha is what dials the strength back.
- A **dark paper** has to replace the page rather than tint it, so `slate-paper`
  is the one entry here at `normal`. Multiplied, it would come out as the page.

**The trap worth stating once:** every texture in this library was first built
too subtle, and the reason is that a mark is diluted twice between the file and
the page — by its own alpha and again by the layer opacity. Look at it over a
real handout at the manifest's own numbers before deciding it is right.

## The textures are generated, and the generator is in the project

They are **procedural**, written by `server/tools/make-textures.js`:

```
node server/tools/make-textures.js              # everything, about 40 seconds
node server/tools/make-textures.js laid-paper   # one, by id
node server/tools/make-textures.js --list
```

The recipes are `server/tools/textures/papers.js` and `.../overlays.js`, one
function each, built from the primitives in `server/tools/lib/texture.js`.
Every generator is seeded, so re-running the tool reproduces the same files
byte for byte — a texture tweak shows up in a diff as a texture tweak rather
than as noise.

The tool does **not** write `manifest.json`. It checks it instead, and prints
the line to paste for any texture it generates that the manifest has not heard
of. A generator that owned the manifest would delete every hand-added texture
on its next run, and the whole design of this feature is that hand-adding works.

**Any of these files can be replaced by a real scan.** Overwrite the file, keep
the name, change nothing else; if the real texture is much darker or lighter
than the generated one, its `opacity` in the manifest is the number to adjust.
`parchment_folded.png` is left over from before the paper/overlay split, is in
no manifest entry, and can be deleted — `fold-quarter` replaced it.

## What is here

**Papers:** wool paper, parchment, foxed parchment, laid paper, cotton rag,
papyrus, vellum, slate paper, coarse pulp.

**Overlays:** single fold, quarter fold, tri-fold, crumple, scuffs and
scratches, scorched edges, cup ring, ink splatter, water damage.

`server/tools/texture-sheet.js` renders every one of them over the same sample
handout and leaves four contact sheets in `.cache/shots/` — two overviews and
two at 1:1, because anything about grain, weave or a crease's highlight simply
is not there in a page scaled to fit a grid.
