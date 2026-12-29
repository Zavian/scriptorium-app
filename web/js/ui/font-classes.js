/**
 * font-classes.js -- the class filter rail, and the vocabulary reconciliation
 * behind it.
 *
 * THE PROBLEM. The reference for this panel is Photoshop's font list, whose
 * class rail reads: All Classes, Serif, Slab Serif, Sans Serif, Script,
 * Monospace, Handwritten, Blackletter, Decorative. Our pipeline
 * (server/fonts/classify.js) derives nine categories from the font binaries:
 * serif, sans, slab, script, blackletter, mono, decorative, symbol, unknown.
 *
 * Eight of the nine line up one-for-one. Two things do not, and both are
 * decided here rather than in the classifier, because they are questions about
 * what to show a person, not about what a font file says.
 *
 *  1. SCRIPT AND HANDWRITTEN ARE TWO ENTRIES, AS IN PHOTOSHOP -- BUT THE SPLIT
 *     IS SOFTER THAN THE OTHER NINE AND THE UI SAYS SO.
 *     The distinction is real: a copperplate script is a joined, pen-made face
 *     and a felt-tip scrawl is not. The only binary signal that separates them
 *     is PANOSE byte 6 (bTopology) on family type 3 -- values 5-7 are cursive
 *     (Script), 2-4 are roman/unjoined (Handwritten), 8-10 are Blackletter.
 *     Plenty of families leave it at 0.
 *
 *     For those, classify.js falls back to the name and sets
 *     `family.handSplitGuessed`, which the panel shows as a "which kind?"
 *     badge. That is the honest shape: the class ("this is a hand") comes from
 *     the binary and is solid; only the sub-class is a guess, and it is marked
 *     as one. Anything mis-filed is one dropdown away from being fixed for
 *     good, in the same override layer everything else uses.
 *
 *     An earlier version of this file merged the two into "Script &
 *     Handwritten" on the grounds that a half-reported class is worse than an
 *     honest merged one. That was the right instinct and the wrong trade: it
 *     cost the user a distinction he actually browses by, to avoid a badge.
 *
 *  2. WE HAVE TWO CLASSES PHOTOSHOP LACKS, AND BOTH EARN THEIR PLACE.
 *     `symbol` keeps Wingdings and the emoji fonts out of the text faces --
 *     which is the single worst failure a font picker can have, and the reason
 *     classify.js has a name veto at all.
 *     `unknown` is 179 of 423 families here. Photoshop has no equivalent
 *     because it never admits to not knowing. We do, and the rail entry is the
 *     way in to fixing it: filter to Unclassified and set the class on each row,
 *     which writes to data/font-overrides.json through the stage 1 override
 *     layer and is permanent.
 *
 * ORDER follows Photoshop's rail (serif family first, then sans, then the
 * display classes) so the muscle memory transfers, with our two additions at
 * the end where they do not interrupt it.
 */

/**
 * `id` is either a category id from server/fonts/classify.js, or one of the two
 * pseudo-classes below, which are filters rather than classifications:
 *   'all'         everything
 *   'favourites'  whatever the user starred (storage/prefs.js)
 */
export const CLASS_RAIL = [
  { id: 'all', label: 'All Classes', hint: 'Every installed family.' },
  { id: 'favourites', label: '★ Favourites', hint: 'Families you have starred.' },
  { id: 'serif', label: 'Serif', hint: 'Text faces with finishing strokes.' },
  { id: 'slab', label: 'Slab Serif', hint: 'Heavy, squared-off serifs.' },
  { id: 'sans', label: 'Sans Serif', hint: 'Text faces without serifs.' },
  {
    id: 'script',
    label: 'Script',
    hint: 'Joined, pen-made faces: calligraphy, copperplate, brush.',
  },
  { id: 'mono', label: 'Monospace', hint: 'Fixed-pitch faces.' },
  {
    id: 'handwritten',
    label: 'Handwritten',
    hint:
      'Unjoined hand lettering: print hands, markers, scrawls. Fonts whose binaries did not say ' +
      'which of the two they are carry a “which kind?” badge — set the class on the row to settle it.',
  },
  { id: 'blackletter', label: 'Blackletter', hint: 'Fraktur, Textura, Old English. Not "Gothic" the sans-serif.' },
  { id: 'decorative', label: 'Decorative', hint: 'Ornamental, novelty and display faces.' },
  { id: 'symbol', label: 'Symbol', hint: 'Dingbats and emoji. Not in Photoshop; here so they stay out of the text faces.' },
  {
    id: 'unknown',
    label: 'Unclassified',
    hint:
      'The font file carries no classification metadata. Set the class on a row to fix it ' +
      'permanently -- it is written to data/font-overrides.json.',
  },
];

/** Pseudo-classes are filters, not categories a font can be assigned. */
export const PSEUDO_CLASSES = new Set(['all', 'favourites']);

/**
 * @param {string} classId A rail id.
 * @param {Object} family A family record from /api/fonts.
 * @param {(familyId: string) => boolean} isFavourite
 */
export function familyMatchesClass(classId, family, isFavourite) {
  if (classId === 'all') return true;
  if (classId === 'favourites') return isFavourite(family.id);
  return family.category === classId;
}

/**
 * The options offered by a row's class dropdown: the real categories only, in
 * rail order, so the dropdown and the rail read the same way round.
 *
 * @param {Array<{id: string, label: string}>} serverCategories `library.categories`
 */
export function assignableClasses(serverCategories) {
  const labels = new Map(CLASS_RAIL.map((entry) => [entry.id, entry.label]));
  return serverCategories
    .filter((category) => !PSEUDO_CLASSES.has(category.id))
    .map((category) => ({ id: category.id, label: labels.get(category.id) ?? category.label }))
    .sort((a, b) => railIndex(a.id) - railIndex(b.id));
}

function railIndex(id) {
  const index = CLASS_RAIL.findIndex((entry) => entry.id === id);
  return index === -1 ? CLASS_RAIL.length : index;
}

/** The rail label for a category id, for badges and tooltips. */
export function classLabel(id) {
  return CLASS_RAIL.find((entry) => entry.id === id)?.label ?? id;
}
