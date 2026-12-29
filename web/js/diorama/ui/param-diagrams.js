/**
 * param-diagrams.js -- tiny inline SVG pictures of what each Properties control
 * does, drawn from the control's CURRENT value.
 *
 * ============================================================================
 * WHY THIS EXISTS.
 * ============================================================================
 *
 * Emanuele, on the Properties panel: "there is SO MUCH text... perhaps we
 * summarize a bit more, and also u could create some previews with SVGs/GIFs so
 * that i can understand better what each parameter does". He is right about both
 * halves. Bleed, sample inset and snap tolerance are all SPATIAL quantities, and
 * the panel was explaining them in two sentences each — which is the worst medium
 * for "how far past the edge" that there is.
 *
 * ============================================================================
 * THREE DECISIONS, AND THE REASONS.
 * ============================================================================
 *
 * 1. SVG, NOT GIF. A GIF would be an asset pipeline: a tool to make them, files to
 *    serve, a step to redo whenever a default changes, and no way to show the
 *    user's own value. These are strings built in this file, so they cost nothing to
 *    ship, stay sharp at any zoom, and inherit the app's colours.
 *
 * 2. DRAWN FROM THE LIVE VALUE, which is the whole reason they are generated
 *    rather than drawn once. Every function here takes the number the field
 *    currently holds, so moving Bleed from 4 to 12 makes the overhang in the
 *    picture visibly wider. A static illustration of "bleed" would be a claim the
 *    panel makes about itself; this one cannot drift from the setting, because it
 *    IS the setting.
 *
 * 3. SCHEMATIC, NOT TO SCALE — and said out loud here because a reader will
 *    otherwise measure one. Four pixels of bleed on a 3600-pixel map is invisible
 *    at any size that fits a sidebar, so each diagram maps the value through
 *    `emphasise()` onto a range that reads. What is honest is the DIRECTION and the
 *    RELATIVE size: more bleed is always more overhang, zero always looks like
 *    nothing. The exact number is printed next to the picture, which is where
 *    exactness belongs.
 *
 * Every function returns an SVG STRING, for `el('div', { html })`. No DOM, no
 * state, no imports — which also makes them trivially checkable: the harness
 * renders each one and counts the ink.
 */

/** The box every diagram draws into. Wide and short, to sit under a field. */
const W = 232;
const H = 56;

const INK = 'var(--text)';
const MUTED = 'var(--text-muted)';
const ACCENT = 'var(--accent)';
const INFO = 'var(--info)';
const OK = 'var(--ok)';
const WARN = 'var(--warn)';
const PAPER = 'var(--bg-sunken)';

/**
 * Maps a real parameter value onto a visible number of SVG units.
 *
 * SQUARE ROOT, not linear. Linear would make the useful end of every one of these
 * ranges — 0 to 8 out of a possible 40 — occupy a fifth of the picture and change
 * invisibly, while the far end nobody uses got all the room. A root curve spends
 * most of the drawing on the part of the range people actually set, and still never
 * lets a larger value draw smaller than a smaller one.
 */
function emphasise(value, max, pixels) {
  const clamped = Math.max(0, Math.min(max, Number(value) || 0));
  return Math.round(Math.sqrt(clamped / max) * pixels);
}

const frame = (body) =>
  // `xmlns` is not needed when this is parsed as HTML, and IS needed the moment the
  // same string is loaded as a standalone image — which the harness does to measure
  // the ink. One attribute, and the string works in both places.
  `<svg xmlns="http://www.w3.org/2000/svg" class="param-diagram" viewBox="0 0 ${W} ${H}" ` +
  `width="${W}" height="${H}" role="img" aria-hidden="true">` +
  `<rect x="0" y="0" width="${W}" height="${H}" rx="6" fill="${PAPER}"/>${body}</svg>`;

/**
 * A label. The font comes from `.param-diagram text` in diorama.css rather than
 * from an attribute here: `font-family` as a presentation attribute would need the
 * token spelled out again, and the one place the UI font is named should stay one
 * place.
 */
const label = (x, y, text, colour = MUTED, anchor = 'start') =>
  `<text x="${x}" y="${y}" fill="${colour}" text-anchor="${anchor}">${text}</text>`;

/**
 * BLEED: how far a layer's silhouette is grown outward, so a stack shows no seam.
 *
 * Two stacked bands seen from the side, which is how the problem is seen in TTS: the
 * upper layer's edge overhanging the lower one. The overhang is the value; at zero
 * the two edges line up exactly and a hairline of background shows through, which is
 * drawn as the gap it is.
 */
export function bleedDiagram(value) {
  const bleed = emphasise(value, 40, 34);
  const edge = 118;
  const zero = Number(value) === 0;
  return frame(
    // The lower layer: everything left of the shared edge.
    `<rect x="10" y="30" width="${edge - 10}" height="16" fill="${INFO}" opacity="0.55"/>` +
      // The upper layer, sitting on top and reaching PAST the edge by the bleed.
      `<rect x="10" y="12" width="${edge - 10 + bleed}" height="16" fill="${ACCENT}" opacity="0.85"/>` +
      // The seam the bleed exists to close.
      `<line x1="${edge}" y1="8" x2="${edge}" y2="50" stroke="${MUTED}" stroke-width="1" stroke-dasharray="3 3"/>` +
      (zero
        ? `<line x1="${edge}" y1="12" x2="${edge}" y2="28" stroke="${WARN}" stroke-width="2"/>` +
          label(edge + 8, 22, 'no overlap — seam', WARN)
        : `<line x1="${edge}" y1="20" x2="${edge + bleed}" y2="20" stroke="${OK}" stroke-width="2"/>` +
          label(edge + bleed + 5, 23, `${value}px under`, OK)) +
      label(12, 10, 'upper layer', MUTED) +
      label(12, 56, 'layer below', MUTED),
  );
}

/**
 * SAMPLE INSET: how far inside the polygon the cliff-face colour is taken from.
 *
 * The polygon edge as a vertical line with the anti-aliased seam sitting on it, an
 * arrow going inward by the inset, and the two colours the choice is between. The
 * point the picture has to make is that the colour ON the boundary is a blend of
 * both sides and therefore belongs to neither.
 */
export function sampleInsetDiagram(value) {
  const inset = emphasise(value, 40, 60);
  const edge = 70;
  return frame(
    `<rect x="10" y="10" width="${edge - 10}" height="36" fill="${MUTED}" opacity="0.25"/>` +
      `<rect x="${edge}" y="10" width="${W - edge - 10}" height="36" fill="${INFO}" opacity="0.45"/>` +
      // The seam: a two-pixel band of neither colour, which is the thing to avoid.
      `<rect x="${edge - 2}" y="10" width="4" height="36" fill="${WARN}" opacity="0.8"/>` +
      `<line x1="${edge}" y1="28" x2="${edge + inset}" y2="28" stroke="${INK}" stroke-width="1.5"/>` +
      `<circle cx="${edge + inset}" cy="28" r="3.5" fill="${INK}"/>` +
      label(14, 9, 'outside', MUTED) +
      label(edge + 4, 9, 'inside the polygon', MUTED) +
      label(edge + inset + 6, 45, Number(value) === 0 ? 'on the seam' : `${value}px in`, Number(value) === 0 ? WARN : INK),
  );
}

/**
 * EDGE SNAP: how far a vertex is pulled onto a boundary in the art.
 *
 * The radius is the control; the black line is what it finds. Zero draws the circle
 * away entirely and leaves the vertex where it was put, because "0 turns it off" is
 * the most important thing this field does and a picture of it is worth more than
 * the sentence.
 */
export function snapToleranceDiagram(value) {
  const radius = emphasise(value, 40, 22);
  const off = Number(value) === 0;
  const cx = 86;
  const cy = 28;
  const lineX = 118;
  return frame(
    // The black ink outline the snap prefers (stage 4, decision 27).
    `<rect x="${lineX - 2}" y="8" width="4" height="40" fill="#000" opacity="0.85"/>` +
      label(lineX + 8, 15, 'black outline', MUTED) +
      (off
        ? ''
        : `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${INFO}" stroke-width="1" stroke-dasharray="3 3"/>`) +
      `<circle cx="${cx}" cy="${cy}" r="3" fill="${MUTED}"/>` +
      (off
        ? label(cx - 30, 46, 'snapping off — vertex stays put', WARN)
        : `<line x1="${cx}" y1="${cy}" x2="${lineX}" y2="${cy}" stroke="${OK}" stroke-width="1.5" stroke-dasharray="2 2"/>` +
          `<circle cx="${lineX}" cy="${cy}" r="3.5" fill="${OK}"/>` +
          label(cx - 24, 48, `pulled from up to ${value}px away`, OK)),
  );
}

/**
 * COLOUR TOLERANCE: how far from the clicked colour a pixel may be and still count.
 *
 * A ramp away from the seed colour with a cut line where the tolerance falls.
 * Everything left of the line is in the region, everything right of it is not, which
 * is the entire meaning of the number and takes a paragraph to say in words.
 */
export function colourToleranceDiagram(value, max = 120) {
  const cut = Math.round(16 + (Math.max(0, Math.min(max, Number(value) || 0)) / max) * (W - 42));
  const swatches = Array.from({ length: 12 }, (_, i) => {
    const x = 16 + i * ((W - 32) / 12);
    const width = (W - 32) / 12 - 1;
    const inside = x + width / 2 < cut;
    // One hue, walked away from the seed: this detector compares colour and is
    // deliberately generous about brightness (see detect/image-data.js).
    const hue = 205 + i * 7;
    return `<rect x="${x}" y="16" width="${width}" height="22" fill="hsl(${hue} ${60 - i * 4}% ${48 + i * 2}%)" opacity="${inside ? 1 : 0.35}"/>`;
  }).join('');
  return frame(
    swatches +
      `<line x1="${cut}" y1="12" x2="${cut}" y2="42" stroke="${ACCENT}" stroke-width="2"/>` +
      label(16, 12, 'clicked colour', MUTED) +
      label(Math.min(cut + 5, W - 10), 50, `${value}`, ACCENT) +
      label(16, 50, 'same region', OK),
  );
}

/**
 * VERTEX BUDGET: roughly how many vertices a traced region comes back with.
 *
 * The same coastline drawn with the number of vertices the budget asks for, so the
 * trade the field is really offering — editable against faithful — is the thing you
 * are looking at. The curve is fixed; only the sampling changes.
 */
export function vertexBudgetDiagram(value, max = 400) {
  const count = Math.max(4, Math.min(48, Math.round((Math.max(12, Number(value) || 12) / max) * 48)));
  const coast = (t) =>
    // An arbitrary but FIXED wiggle: the picture is about vertex spacing, so the
    // shape must not change when the number does.
    28 + 12 * Math.sin(t * 6.1) + 5 * Math.sin(t * 17.3) + 3 * Math.sin(t * 31.7);
  const points = Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    return { x: 12 + t * (W - 24), y: coast(t) };
  });
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const dots = points.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="1.8" fill="${ACCENT}"/>`).join('');
  return frame(
    `<path d="${path}" fill="none" stroke="${INFO}" stroke-width="1.5"/>${dots}` +
      label(12, 52, `${value} vertices — ${Number(value) < 80 ? 'easy to edit' : 'faithful to the art'}`, MUTED),
  );
}

/** A fixed wobbly stroke, as an SVG path, for the two lasso diagrams. */
const ROUGH_STROKE = (() => {
  const points = Array.from({ length: 40 }, (_, i) => {
    const t = i / 39;
    return { x: 14 + t * (W - 28), y: 28 + 7 * Math.sin(t * 5.4 + 0.6) + 3 * Math.sin(t * 13.1) };
  });
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
})();

/**
 * LASSO SLACK: how far the drawn stroke may stray from the real boundary.
 *
 * The stroke as a wobbly line, the band the slack opens around it as a thick
 * translucent sleeve, and the real edge as a straight line crossing the band. The
 * claim the picture has to make is the one sentence of prose that matters: THE REAL
 * EDGE HAS TO BE INSIDE THE BAND. At a small slack the straight line leaves the
 * sleeve and the picture says so.
 */
export function lassoSlackDiagram(value) {
  const slack = Math.max(2, emphasise(value, 25, 20));
  // The straight "real edge" is deliberately placed where it is only enclosed once
  // the slack is reasonably large, so the two outcomes are both reachable by moving
  // the control — a diagram that always says the same thing is a decoration.
  const reach = 13;
  const encloses = slack >= reach;
  return frame(
    `<path d="${ROUGH_STROKE}" fill="none" stroke="${OK}" stroke-width="${slack * 2}" stroke-linecap="round" opacity="0.28"/>` +
      `<line x1="14" y1="20" x2="${W - 14}" y2="38" stroke="${encloses ? INFO : WARN}" stroke-width="2"/>` +
      `<path d="${ROUGH_STROKE}" fill="none" stroke="${OK}" stroke-width="1.5" stroke-dasharray="5 3"/>` +
      label(14, 11, 'your stroke', OK) +
      label(
        W - 14,
        11,
        encloses ? `real edge within ${value}%` : 'real edge out of reach',
        encloses ? INFO : WARN,
        'end',
      ),
  );
}

/**
 * SNAP TO LINEWORK: the traced boundary pulled onto the drawn line, along its length.
 *
 * Deliberately the same vocabulary as `snapToleranceDiagram` — a black bar for the
 * ink, green for where the point ends up — because it is the same machinery; the
 * difference the picture has to carry is that it happens all along a PATH rather than
 * at one vertex, so there are several arrows instead of one. At zero the traced line
 * stays where the classifier put it, parallel to the ink and not on it.
 */
export function refineToleranceDiagram(value) {
  const off = Number(value) === 0;
  const pull = emphasise(value, 40, 14);
  const inkY = 38;
  const tracedY = inkY - Math.max(4, 18 - pull);
  const arrows = off
    ? ''
    : Array.from({ length: 5 }, (_, i) => {
        const x = 32 + i * 42;
        return (
          `<line x1="${x}" y1="${tracedY}" x2="${x}" y2="${inkY - 3}" stroke="${OK}" stroke-width="1.5"/>` +
          `<circle cx="${x}" cy="${inkY - 3}" r="2.6" fill="${OK}"/>`
        );
      }).join('');
  return frame(
    `<rect x="10" y="${inkY}" width="${W - 20}" height="4" fill="#000" opacity="0.85"/>` +
      label(10, 54, 'drawn outline', MUTED) +
      `<line x1="10" y1="${tracedY}" x2="${W - 10}" y2="${tracedY}" stroke="${off ? WARN : INFO}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
      arrows +
      label(10, 14, 'traced boundary', off ? WARN : INFO) +
      label(W - 10, 14, off ? 'snapping off' : `pulled up to ${value}px`, off ? WARN : OK, 'end'),
  );
}

/**
 * The diagram for a field, by the field's id. One table, so the inspector asks for
 * a picture by naming the control rather than by importing five functions and
 * remembering which goes with which.
 */
export const DIAGRAMS = {
  'export-bleed': bleedDiagram,
  'export-sample-inset': sampleInsetDiagram,
  'detect-snap-tolerance': snapToleranceDiagram,
  'detect-colour-tolerance': colourToleranceDiagram,
  'detect-vertex-budget': vertexBudgetDiagram,
  'detect-lasso-slack': lassoSlackDiagram,
  'detect-refine-tolerance': refineToleranceDiagram,
};
