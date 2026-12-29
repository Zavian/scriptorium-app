/**
 * selftest.js -- drives a real editor and checks what it did.
 *
 * DEV TOOLING, not part of the app. It loads /editor.html in an iframe and
 * pokes it with synthetic pointer, wheel and keyboard events -- the same events
 * a hand produces -- then asserts against the resolved model and against pixels
 * read back off the canvas.
 *
 * Why it exists: a canvas editor has no DOM to inspect, so "it looks right" is
 * the only test most people run, and it stops being true the first time someone
 * changes the camera maths. This is the cheapest thing that can catch that. It
 * is not a unit-test framework and does not want to become one.
 *
 * Run it: start the server and open http://127.0.0.1:5180/dev/selftest.html.
 * Headless: chrome --headless=new --virtual-time-budget=15000 --dump-dom <url>
 *
 * The app itself is untouched by this file apart from `window.scriptorium`,
 * the console handle editor.js already exposes.
 */

const results = document.getElementById('results');
const iframe = document.getElementById('app');
const log = [];
let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    log.push(`PASS  ${name}`);
  } else {
    failed += 1;
    log.push(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
  results.textContent = log.join('\n');
}

const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for the editor in the frame to finish booting.
 *
 * Since stage 3 the boot is asynchronous -- it reads preferences and possibly a
 * saved document out of IndexedDB before it has a document at all -- so "the
 * iframe fired load" is no longer the same as "the editor is ready". The editor
 * sets `scriptorium.booted` when it genuinely is; polling for that is both
 * faster than a fixed sleep and correct on a slow machine.
 */
async function waitForBoot(timeoutMs = 15000) {
  await new Promise((resolve) => {
    if (iframe.contentDocument?.readyState === 'complete') resolve();
    else iframe.addEventListener('load', resolve, { once: true });
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (iframe.contentWindow?.scriptorium?.booted) {
      await wait(250); // first fit, first paint, the font library fetch
      return true;
    }
    await wait(50);
  }
  return false;
}

async function main() {
  await waitForBoot();

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  const app = win.scriptorium;
  const canvas = doc.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  const dpr = win.devicePixelRatio || 1;

  if (!app) {
    check('editor booted', false, 'window.scriptorium missing -- the module probably threw');
    finish();
    return;
  }
  check('editor booted', true);

  // --- helpers tied to this editor instance --------------------------------

  const scene = () => app.getScenes().find((entry) => entry.handout.id === app.store.activeHandoutId);
  const layerByRole = (role) => scene().resolved.layers.find((layer) => layer.role === role);

  /** Screen point at a fraction across a layer's box. */
  function pointOn(layer, fx = 0.5, fy = 0.5) {
    const { handout } = scene();
    const { frame } = layer;
    return app.camera.worldToScreen(
      handout.position.x + frame.x + frame.w * fx,
      handout.position.y + frame.y + frame.h * fy,
    );
  }

  function client(point) {
    const rect = canvas.getBoundingClientRect();
    return { clientX: rect.left + point.x, clientY: rect.top + point.y };
  }

  function pointerEvent(type, point, options = {}) {
    canvas.dispatchEvent(
      new win.PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        isPrimary: true,
        button: options.button ?? 0,
        buttons: type === 'pointerup' ? 0 : 1,
        ...client(point),
        ...options,
      }),
    );
  }

  /** A press-move-release with intermediate moves, like a real drag. */
  async function drag(from, to, options = {}) {
    pointerEvent('pointerdown', from, options);
    for (let step = 1; step <= 4; step += 1) {
      pointerEvent('pointermove', {
        x: from.x + ((to.x - from.x) * step) / 4,
        y: from.y + ((to.y - from.y) * step) / 4,
      }, options);
    }
    pointerEvent('pointerup', to, options);
    await wait(40);
  }

  function pixelAt(point) {
    const data = ctx.getImageData(Math.round(point.x * dpr), Math.round(point.y * dpr), 1, 1).data;
    return `#${[data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }

  /**
   * Waits for the editor to have painted. Raced against a timer because a
   * headless Chrome run under --virtual-time-budget can starve
   * requestAnimationFrame, and a test that hangs tells you nothing.
   */
  async function nextPaint() {
    await Promise.race([
      new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))),
      wait(250),
    ]);
  }

  /**
   * Polls until a pixel is the colour we expect. Because of the rAF race above,
   * "wait one frame then read a pixel" is not reliable under virtual time; this
   * turns a flaky assertion into a slow-but-certain one.
   */
  async function pixelBecomes(point, expected, tries = 10) {
    let seen = '';
    for (let attempt = 0; attempt < tries; attempt += 1) {
      app.renderNow(); // synchronous paint; do not trust rAF under virtual time
      seen = pixelAt(point).toLowerCase();
      if (seen === expected.toLowerCase()) return { ok: true, seen };
      await wait(30);
    }
    return { ok: false, seen };
  }

  // --- 1. the opening document --------------------------------------------

  check('two handouts on the canvas', app.store.handouts.length === 2, `got ${app.store.handouts.length}`);
  check(
    'the second handout is a variant (shares content)',
    app.store.handouts[0].contentId === app.store.handouts[1].contentId,
  );
  check(
    'the two handouts use different presets',
    app.store.handouts[0].presetId !== app.store.handouts[1].presetId,
  );
  check('opening zoom is sane', app.camera.zoom > 0.15 && app.camera.zoom < 4, `${app.camera.zoom}`);

  const title = layerByRole('title');
  check('title layer resolved', Boolean(title) && title.type === 'text');
  check('body text wrapped to more than one line', layerByRole('body').frame.h > 60);
  check(
    'signature took its rotation from the preset',
    Math.abs(layerByRole('signature').frame.rotation) > 0.5,
  );

  app.renderNow();
  const paper = pixelAt(pointOn(layerByRole('body'), 0.98, 0.98));
  check('page background painted', paper.toLowerCase() !== '#0d0e13', `sampled ${paper}`);

  // --- 2. selection and moving --------------------------------------------

  pointerEvent('pointerdown', pointOn(title));
  pointerEvent('pointerup', pointOn(title));
  await wait(30);
  check('clicking a layer selects it', app.store.selection.length === 1 && app.store.isSelected(title.id));

  const before = { ...layerByRole('title').frame };
  const startPoint = pointOn(layerByRole('title'));
  // Ctrl suspends snapping, so the move is exactly the pointer delta and the
  // assertion below can be about arithmetic rather than about the snap rules.
  await drag(startPoint, { x: startPoint.x + 60, y: startPoint.y + 40 }, { ctrlKey: true });
  const afterMove = layerByRole('title').frame;
  const expectedDx = 60 / app.camera.zoom;
  check(
    'dragging moves the layer by the pointer delta',
    near(afterMove.x - before.x, expectedDx, 3),
    `moved ${(afterMove.x - before.x).toFixed(1)} expected ${expectedDx.toFixed(1)}`,
  );
  check('dragging wrote a placement override', layerByRole('title').frameSource === 'override');

  app.store.undo();
  check('undo restores preset placement', layerByRole('title').frameSource === 'preset');

  // --- 3. snapping ---------------------------------------------------------

  const pageCentreX = scene().handout.size.width / 2;
  // Park the body well off centre, then drag it back to *nearly* centred: the
  // drag has to be big enough to beat the drag threshold, and must land inside
  // the snap tolerance without being exact.
  const body = layerByRole('body');
  app.store.setFrame(app.store.activeHandoutId, body.id, { ...body.frame, x: body.frame.x - 120 });
  app.store.select(body.id);
  const offset = layerByRole('body');
  const missBy = 4 / app.camera.zoom; // a few screen px short of the centre line
  const wantedDx = pageCentreX - (offset.frame.x + offset.frame.w / 2) - missBy;
  const from = pointOn(layerByRole('body'));
  await drag(from, { x: from.x + wantedDx * app.camera.zoom, y: from.y });
  const snapped = layerByRole('body').frame;
  // Which line it snaps to is decided by whichever is nearest, and here the
  // title's left edge (preset x 0.10) is a hair closer than the page centre --
  // so the honest assertion is "it landed on an alignment line", not "it landed
  // on the one I had in mind".
  const titleLeft = layerByRole('title').frame.x;
  const lines = [0, pageCentreX, titleLeft, scene().handout.size.width];
  const edges = [snapped.x, snapped.x + snapped.w / 2, snapped.x + snapped.w];
  const landed = edges.some((edge) => lines.some((line) => near(edge, line, 1)));
  check(
    'a near miss snaps onto an alignment line',
    landed,
    `edges ${edges.map((value) => value.toFixed(1)).join('/')} vs lines ${lines.join('/')}`,
  );
  check(
    'snapping actually moved it (it was not already aligned)',
    !near(snapped.x + snapped.w / 2, pageCentreX - missBy, 0.6),
  );
  check('the move was one undo step', app.store.undoLabel === 'move layer', `${app.store.undoLabel}`);
  app.store.undo();
  app.store.undo(); // and the setFrame that parked it
  check('the body is back where the preset put it', layerByRole('body').frameSource === 'preset');

  // --- 4. resize and rotate ------------------------------------------------

  app.store.select(layerByRole('title').id);
  await nextPaint();
  const beforeResize = { ...layerByRole('title').frame };
  const se = pointOn(layerByRole('title'), 1, 1);
  await drag(se, { x: se.x + 40, y: se.y + 30 });
  const resized = layerByRole('title').frame;
  check(
    'the south-east handle resizes the box',
    resized.w > beforeResize.w + 20 && resized.h > beforeResize.h + 10,
    `${beforeResize.w}x${beforeResize.h} -> ${resized.w}x${resized.h}`,
  );
  check(
    'resizing keeps the opposite corner still',
    near(resized.x, beforeResize.x, 2) && near(resized.y, beforeResize.y, 2),
    `corner moved to ${resized.x},${resized.y}`,
  );

  const geometryTop = pointOn(layerByRole('title'), 0.5, 0);
  const rotateHandle = { x: geometryTop.x, y: geometryTop.y - 26 };
  await drag(rotateHandle, { x: rotateHandle.x + 60, y: rotateHandle.y + 60 });
  check('the round handle rotates the layer', Math.abs(layerByRole('title').frame.rotation) > 3,
    `rotation ${layerByRole('title').frame.rotation}`);

  // --- 5. text editing, and content sharing --------------------------------

  const target = layerByRole('title');
  canvas.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, ...client(pointOn(target)) }));
  await wait(60);
  const overlay = doc.querySelector('.canvas-text-editor');
  check('double click opens the in-place editor', Boolean(overlay) && overlay.hidden === false);

  // The overlay must sit where the canvas was drawing the text, or starting to
  // type makes the words jump. Compared at the CENTRE: the layer is rotated by
  // now, and a rotated element's top-left is the corner of its bounding box,
  // not the corner of the box itself. The centre is rotation-invariant.
  const overlayBox = overlay.getBoundingClientRect();
  const canvasBox = canvas.getBoundingClientRect();
  const wantedCentre = pointOn(layerByRole('title'), 0.5, 0.5);
  const overlayCentre = {
    x: overlayBox.left + overlayBox.width / 2 - canvasBox.left,
    y: overlayBox.top + overlayBox.height / 2 - canvasBox.top,
  };
  check(
    'the text overlay lands on the layer it is editing',
    near(overlayCentre.x, wantedCentre.x, 6) && near(overlayCentre.y, wantedCentre.y, 6),
    `overlay centre ${overlayCentre.x.toFixed(1)},${overlayCentre.y.toFixed(1)} ` +
      `vs layer ${wantedCentre.x.toFixed(1)},${wantedCentre.y.toFixed(1)}`,
  );

  overlay.value = 'Proclamation of the Warden';
  overlay.dispatchEvent(new win.Event('input', { bubbles: true }));
  await wait(40);
  check('typing updates the layer live', layerByRole('title').text === 'Proclamation of the Warden');

  overlay.dispatchEvent(new win.FocusEvent('blur'));
  await wait(40);
  check('committing closes the overlay', doc.querySelector('.canvas-text-editor').hidden === true);

  const other = app.store.handouts.find((handout) => handout.id !== app.store.activeHandoutId);
  const otherScene = app.getScenes().find((entry) => entry.handout.id === other.id);
  check(
    'the variant shows the same edited words (content is shared)',
    otherScene.resolved.layers.find((layer) => layer.role === 'title').text ===
      'Proclamation of the Warden',
  );
  check(
    'the variant keeps its own look (style is not shared)',
    otherScene.resolved.layers.find((layer) => layer.role === 'title').style.colour !==
      layerByRole('title').style.colour,
  );

  // --- 6. layer state, order, opacity --------------------------------------

  const signature = layerByRole('signature');
  app.store.setLayerState(app.store.activeHandoutId, signature.id, { hidden: true });
  check('hiding a layer marks it hidden', layerByRole('signature').hidden === true);
  await nextPaint();
  app.store.setLayerState(app.store.activeHandoutId, signature.id, { hidden: false });

  app.store.setLayerState(app.store.activeHandoutId, signature.id, { locked: true });
  const lockedPoint = pointOn(layerByRole('signature'));
  pointerEvent('pointerdown', lockedPoint);
  pointerEvent('pointerup', lockedPoint);
  await wait(30);
  check('a locked layer cannot be grabbed', !app.store.isSelected(signature.id));
  app.store.setLayerState(app.store.activeHandoutId, signature.id, { locked: false });

  app.store.select(layerByRole('body').id);
  app.store.setStyleOverride(app.store.activeHandoutId, layerByRole('body').id, { opacity: 0.45 });
  check('opacity is a style override', layerByRole('body').overriddenKeys.includes('opacity'));
  check('opacity resolved', near(layerByRole('body').style.opacity, 0.45, 0.001));

  const orderBefore = scene().resolved.layers.map((layer) => layer.role).join(',');
  app.store.select(layerByRole('body').id);
  app.actions.nudgeOrder(1);
  const orderAfter = scene().resolved.layers.map((layer) => layer.role).join(',');
  check('bring forward changes the stacking order', orderBefore !== orderAfter, `${orderBefore} -> ${orderAfter}`);
  app.store.undo();

  // --- 7. camera -----------------------------------------------------------

  const zoomBefore = app.camera.zoom;
  canvas.dispatchEvent(
    new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -240, ...client({ x: 400, y: 400 }) }),
  );
  check('wheel zooms in', app.camera.zoom > zoomBefore, `${zoomBefore} -> ${app.camera.zoom}`);

  // The world point under the cursor must not move when zooming.
  const anchorBefore = app.camera.screenToWorld(400, 400);
  canvas.dispatchEvent(
    new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 240, ...client({ x: 400, y: 400 }) }),
  );
  const anchorAfter = app.camera.screenToWorld(400, 400);
  check(
    'zoom keeps the point under the cursor fixed',
    near(anchorBefore.x, anchorAfter.x, 0.5) && near(anchorBefore.y, anchorAfter.y, 0.5),
  );

  const panBefore = { x: app.camera.x, y: app.camera.y };
  win.dispatchEvent(new win.KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
  await drag({ x: 500, y: 400 }, { x: 560, y: 430 });
  win.dispatchEvent(new win.KeyboardEvent('keyup', { code: 'Space', bubbles: true }));
  check('space + drag pans', !near(app.camera.x, panBefore.x, 1) || !near(app.camera.y, panBefore.y, 1));

  app.actions.zoomToFit();
  const fitZoom = app.camera.zoom;
  app.store.select(layerByRole('title').id);
  app.actions.zoomToSelection();
  check('zoom to selection zooms closer than fit', app.camera.zoom > fitZoom, `${fitZoom} -> ${app.camera.zoom}`);
  app.actions.zoomToFit();

  // --- 8. marquee ----------------------------------------------------------

  app.store.clearSelection();
  const handout = scene().handout;
  const topLeft = app.camera.worldToScreen(handout.position.x + 4, handout.position.y + 4);
  const bottomRight = app.camera.worldToScreen(
    handout.position.x + handout.size.width - 4,
    handout.position.y + handout.size.height - 4,
  );
  await drag(topLeft, bottomRight);
  check('a marquee selects every layer it touches', app.store.selection.length >= 3, `${app.store.selection.length}`);

  // --- 9. preset swap and page background ----------------------------------

  app.store.clearSelection();
  const colourBefore = layerByRole('title').style.colour;
  app.store.updateHandout(app.store.activeHandoutId, { presetId: 'hasty-scrawl' }, 'swap preset');
  check('swapping the preset restyles the sheet', layerByRole('title').style.colour !== colourBefore);
  check('swapping the preset keeps the words', layerByRole('title').text === 'Proclamation of the Warden');
  app.store.undo();
  check('undo restores the preset', layerByRole('title').style.colour === colourBefore);

  app.store.setPageOverride(app.store.activeHandoutId, { background: '#123456' });
  const repainted = await pixelBecomes(pointOn(layerByRole('body'), 0.98, 0.98), '#123456');
  check('a page background override reaches the canvas', repainted.ok, `saw ${repainted.seen}`);
  app.store.undo();

  // --- 10. host fonts ------------------------------------------------------

  try {
    const library = await fetch('/api/fonts').then((response) => response.json());
    const family = library.families.find((entry) => entry.faceCount > 0);
    const faceId = family.defaultFaceId;
    app.store.setStyleOverride(app.store.activeHandoutId, layerByRole('title').id, {
      fontFaceId: faceId,
      fontFaceLabel: family.name,
    });
    check('a layer can name a host face', layerByRole('title').style.fontFaceId === faceId);
    check('naming a face clears the fallback warning', layerByRole('title').fontFallback === false);

    let loaded = false;
    for (let attempt = 0; attempt < 40 && !loaded; attempt += 1) {
      await wait(50);
      loaded = doc.fonts.check(`20px "sc-face-${faceId}"`);
    }
    check('the face actually loaded into the page', loaded, `family ${family.name}`);
    await nextPaint();
  } catch (error) {
    check('host font test ran', false, error.message);
  }

  // --- 11. the panels agree with the model ---------------------------------

  app.store.clearSelection();
  app.store.select(layerByRole('title').id);
  app.renderNow(); // panels refresh with the frame, and rAF is unreliable here
  await wait(60);
  app.renderNow();
  const alignSelect = [...doc.querySelectorAll('#panel-inspector select')].find((element) =>
    [...element.options].some((option) => option.value === 'center'),
  );
  check(
    'the inspector shows the resolved alignment, not the first option',
    alignSelect?.value === layerByRole('title').style.align,
    `select ${alignSelect?.value} vs style ${layerByRole('title').style.align}`,
  );

  const layerRows = doc.querySelectorAll('#panel-layers .layer-row');
  check(
    'the layers panel lists every layer',
    layerRows.length === scene().resolved.layers.length,
    `${layerRows.length} rows vs ${scene().resolved.layers.length} layers`,
  );
  check(
    'the layers panel lists them top first',
    layerRows[0]?.dataset.blockId === scene().resolved.layers.at(-1).id,
  );
  check(
    'the inspector offers a way into the font panel',
    Boolean(doc.querySelector('#panel-inspector .font-open-button')),
  );

  // --- 12. the font panel --------------------------------------------------

  const titleLayer = layerByRole('title');
  app.store.select(titleLayer.id);
  const fontBefore = layerByRole('title').style.fontFaceId;

  await app.fontPanel.ready;
  app.actions.browseFonts();
  await wait(120);
  app.renderNow();

  check('the font panel opens', app.fontPanel.isOpen === true);
  check(
    'opening it widens the layout to make room',
    doc.getElementById('editor-layout').classList.contains('fonts-open'),
  );
  // Asserted against the rail's own source of truth rather than a hard-coded
  // count: adding a class should not mean editing a number in a test file.
  const railModule = await import('/js/ui/font-classes.js');
  check(
    'the class rail offers every class plus favourites and unclassified',
    doc.querySelectorAll('.font-rail-item').length === railModule.CLASS_RAIL.length,
    `${doc.querySelectorAll('.font-rail-item').length} rail items vs ${railModule.CLASS_RAIL.length} defined`,
  );
  check(
    'the list holds every installed family',
    app.fontPanel.rowCount > 100,
    `${app.fontPanel.rowCount} rows`,
  );

  // Virtualisation: the whole point is that a list of hundreds builds tens.
  const mounted = app.fontPanel.mountedRows;
  check(
    'only the visible rows exist in the DOM',
    mounted.count > 0 && mounted.count < 60 && mounted.count < app.fontPanel.rowCount,
    `${mounted.count} mounted of ${app.fontPanel.rowCount}`,
  );
  // Every child of the spacer, not just `.font-row`: the list also mounts
  // `.font-group` separators, and counting only one kind made this fail the
  // moment the "Recently used" group appeared.
  const mountedElements = doc.querySelectorAll('#panel-fonts .vlist-spacer > *').length;
  check(
    'the mounted rows are real elements',
    mountedElements === mounted.count,
    `${mountedElements} in the DOM vs ${mounted.count} claimed`,
  );

  // ARROW-KEY BROWSING: the feature this whole panel exists for. Stepping the
  // highlight has to change what the canvas draws, live, without a commit.
  const seenFaces = new Set();
  /**
   * The SYNCHRONOUS cost of a step -- the time the browser cannot paint or
   * respond because the panel is working.
   *
   * Deliberately not wall-clock across the `await wait(90)` calls below. A tab
   * that is hidden or occluded has its timers throttled to roughly one per
   * second, so a wall-clock measurement reports ~1000ms per step and fails
   * while the app is perfectly healthy -- which is exactly what happened, and
   * cost a while to work out. Blocking time is what "responsive" means and it
   * is immune to throttling.
   */
  let blockingMs = 0;
  for (let n = 0; n < 25; n += 1) {
    const before = performance.now();
    app.fontPanel.step(1);
    blockingMs += performance.now() - before;
    await wait(90); // just over the panel's preview debounce
    const faceId = layerByRole('title').style.fontFaceId;
    if (faceId) seenFaces.add(faceId);
  }
  check(
    'arrow-key browsing changes the font on the canvas as it goes',
    seenFaces.size >= 5,
    `${seenFaces.size} distinct faces applied over 25 steps`,
  );
  check(
    'the canvas font follows the highlighted row',
    layerByRole('title').style.fontFaceId === app.fontPanel.highlightedPick?.faceId,
    `layer ${layerByRole('title').style.fontFaceId} vs highlight ${app.fontPanel.highlightedPick?.faceId}`,
  );
  // A step must not block long enough to be felt. 16ms is one frame; the
  // budget here is generous because the list also invalidates two rows and
  // scrolls, and a slow machine under a cold font cache is still fine.
  check(
    'stepping stays responsive at the full font count',
    blockingMs / 25 < 25,
    `${(blockingMs / 25).toFixed(1)}ms of blocking per step over ${app.fontPanel.rowCount} rows ` +
      `(${Math.round(blockingMs)}ms total)`,
  );

  const previewedFace = layerByRole('title').style.fontFaceId;
  check('previewing actually set a face', Boolean(previewedFace) && previewedFace !== fontBefore);

  // The whole browse is one transaction: Escape puts it back.
  doc.getElementById('panel-fonts').dispatchEvent(
    new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await wait(60);
  check(
    'escape rolls the whole browse back to the font you started with',
    (layerByRole('title').style.fontFaceId ?? null) === (fontBefore ?? null),
    `back to ${layerByRole('title').style.fontFaceId} (was ${fontBefore})`,
  );
  check('escape closes the panel', app.fontPanel.isOpen === false);

  // And committing keeps it, as one undo step.
  app.actions.browseFonts();
  await wait(120);
  const undoDepthBefore = app.store.undoLabel;
  for (let n = 0; n < 6; n += 1) {
    app.fontPanel.step(1);
    await wait(90);
  }
  const chosen = app.fontPanel.highlightedPick;
  doc.getElementById('panel-fonts').dispatchEvent(
    new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  );
  await wait(80);
  check('enter commits the highlighted font', layerByRole('title').style.fontFaceId === chosen?.faceId);
  app.store.undo();
  check(
    'the whole browse was a single undo step',
    (layerByRole('title').style.fontFaceId ?? null) === (fontBefore ?? null),
    `one undo left it at ${layerByRole('title').style.fontFaceId}, expected ${fontBefore}; ` +
      `label before was ${undoDepthBefore}`,
  );
  app.store.redo();

  // --- 13. favourites, and the class override ------------------------------

  /** Carried to the reload check at the end: a favourite must survive it. */
  let favouriteToSurvive = null;

  const firstStar = doc.querySelector('#panel-fonts .font-star');
  check('every family row carries a favourite star', Boolean(firstStar));
  if (firstStar) {
    // Preferences must be read through the EDITOR's module instance
    // (app.prefs), not by importing prefs.js here: this page and the iframe are
    // separate module graphs, so an import here yields a second copy holding
    // nothing but defaults. That mistake is what made this check fail while the
    // feature worked.
    const starredRow = firstStar.closest('.font-row-family');
    const familyId = starredRow?.dataset.familyId;
    const wasFavourite = app.prefs().favouriteFamilies.includes(familyId);
    firstStar.click();
    await wait(200);
    check(
      'starring a family records it',
      app.prefs().favouriteFamilies.includes(familyId) === !wasFavourite,
      `${familyId}: ${wasFavourite ? 'starred' : 'unstarred'} -> ` +
        JSON.stringify(app.prefs().favouriteFamilies.slice(0, 4)),
    );
    check(
      'the favourites rail counts it',
      Number(doc.querySelector('#panel-fonts [data-class-id="favourites"] .font-rail-count')?.textContent) ===
        app.prefs().favouriteFamilies.length,
    );
    // Leave it starred: the reload check at the end looks for it.
    if (wasFavourite) {
      firstStar.click();
      await wait(150);
      doc.querySelector('#panel-fonts .font-row-family .font-star')?.click();
      await wait(150);
    }
    favouriteToSurvive = app.prefs().favouriteFamilies[0] ?? null;
  }

  check(
    'the rail splits Script from Handwritten, as Photoshop does',
    ['script', 'handwritten'].every((id) => doc.querySelector(`#panel-fonts [data-class-id="${id}"]`)),
  );
  check(
    'each row offers the class dropdown that writes the override',
    Boolean(doc.querySelector('#panel-fonts .font-class-select')),
  );

  // --- 14. the colour picker -----------------------------------------------

  app.store.clearSelection();
  app.store.select(layerByRole('body').id);
  app.renderNow();
  await wait(60);
  app.renderNow();

  /**
   * Is the picker ACTUALLY ON SCREEN?
   *
   * Not `popover.hidden`. That property is what the code sets, not what the
   * user sees, and the two came apart badly: `.colour-popover { display: flex }`
   * in an author stylesheet beats the browser's own `[hidden] { display: none }`
   * whatever the specificity, so `hidden = true` set a flag and changed nothing.
   * Every dismissal check in this file passed, three times, while the popover
   * sat there in front of the user.
   *
   * Assert the outcome, not the mechanism. Anything that can be seen should be
   * checked by asking whether it can be seen.
   */
  function pickerOnScreen() {
    const element = doc.querySelector('.colour-popover');
    return Boolean(element) && win.getComputedStyle(element).display !== 'none';
  }

  const colourField = [...doc.querySelectorAll('#panel-inspector .colour-field')][0];
  check('the inspector uses the app colour field, not <input type=color>', Boolean(colourField));
  check(
    'there is no OS colour input left anywhere in the inspector',
    doc.querySelectorAll('#panel-inspector input[type=color]').length === 0,
  );

  if (colourField) {
    colourField.click();
    await wait(80);
    const popover = doc.querySelector('.colour-popover');
    check('clicking it opens the in-app picker', Boolean(popover) && pickerOnScreen() === true);
    check('the picker has a saturation/value field and two strips', Boolean(popover?.querySelector('.cp-field')) &&
      popover?.querySelectorAll('.cp-strip').length === 2);
    check(
      'the eyedropper is present, and honest about whether it works here',
      Boolean(popover?.querySelector('.cp-eyedropper')) &&
        popover.querySelector('.cp-eyedropper').disabled === !('EyeDropper' in win),
      `EyeDropper in this browser: ${'EyeDropper' in win}`,
    );

    const hex = popover.querySelector('.cp-hex');
    hex.value = '#1188cc';
    hex.dispatchEvent(new win.Event('input', { bubbles: true }));
    hex.dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(80);
    check(
      'typing a hex reaches the layer',
      layerByRole('body').style.colour.toLowerCase().startsWith('#1188cc'),
      layerByRole('body').style.colour,
    );

    // Alpha is the thing <input type=color> could not do at all.
    const alphaBox = popover.querySelector('.cp-alpha-entry input');
    alphaBox.value = '50';
    alphaBox.dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(80);
    check(
      'alpha produces an eight-digit hex',
      /^#[0-9a-f]{8}$/i.test(layerByRole('body').style.colour),
      layerByRole('body').style.colour,
    );

    popover.querySelector('.cp-row .icon-button').click();
    await wait(200);
    // app.prefs(), not an import here -- see the note on favourites above.
    check(
      'saving a swatch keeps it',
      app.prefs().savedSwatches.some((entry) => entry.toLowerCase().startsWith('#1188cc')),
      JSON.stringify(app.prefs().savedSwatches.slice(-3)),
    );

    // --- choosing a colour finishes the job --------------------------------
    // Reported twice. The second report was "I select a colour and the modal
    // doesn't go away", and it was about the SWATCHES: they committed the
    // colour and left the popover up. A discrete choice has to close; a
    // continuous control must not. Both halves are checked.

    check('the picker offers a visible way out', Boolean(popover.querySelector('.cp-done')));

    reopenColourField();
    await wait(120);
    const swatchButtons = [...popover.querySelectorAll('.cp-swatch')];
    check('the picker shows swatches to choose from', swatchButtons.length > 0);

    const pick = swatchButtons.at(-1);
    const pickedColour = pick.title.split(' ')[0];
    pick.click();
    await wait(180);
    check('picking a swatch closes the picker', pickerOnScreen() === false);
    check(
      'and the colour it applied is the one on the swatch',
      layerByRole('body').style.colour.toLowerCase() === pickedColour.toLowerCase(),
      `${layerByRole('body').style.colour} vs ${pickedColour}`,
    );

    // Alt-click is housekeeping, not a choice: it removes the swatch and the
    // picker stays up for the next one.
    //
    // It removes THE ONE THIS SUITE JUST SAVED, not merely the first removable
    // swatch it finds. Taking the first one made the suite quietly destructive:
    // saved swatches are real user data that persists in the browser profile,
    // so every run ate one, and after six runs the defaults were gone and the
    // reload check failed with an empty palette. A test that damages the thing
    // it is testing is worse than no test.
    reopenColourField();
    await wait(120);
    // Make a throwaway swatch of its own to destroy, so the palette this suite
    // finds is the palette it leaves behind. `#1188cc` is left alone: the
    // reload check at the end looks for it.
    const doomedColour = '#0f9d58';
    const hexForDoomed = popover.querySelector('.cp-hex');
    hexForDoomed.value = doomedColour;
    hexForDoomed.dispatchEvent(new win.Event('input', { bubbles: true }));
    hexForDoomed.dispatchEvent(new win.Event('change', { bubbles: true }));
    await wait(120);
    popover.querySelector('.cp-row .icon-button').click(); // the "+" keep-this-colour button
    await wait(200);

    const removable = [...popover.querySelectorAll('.cp-swatch')].find(
      (button) => button.title.includes('alt-click') && button.title.toLowerCase().startsWith(doomedColour),
    );
    check('the + button keeps a new colour as a swatch', Boolean(removable), `looking for ${doomedColour}`);
    if (removable) {
      const countBefore = popover.querySelectorAll('.cp-swatch').length;
      const removedColour = removable.title.split(' ')[0];
      removable.dispatchEvent(new win.MouseEvent('click', { bubbles: true, altKey: true }));
      await wait(250);
      check('alt-clicking a swatch removes it', popover.querySelectorAll('.cp-swatch').length === countBefore - 1);
      check('and does NOT close the picker — it is not a choice of colour', pickerOnScreen() === true);
      check(
        'removing a swatch reaches storage too',
        !app.prefs().savedSwatches.includes(removedColour),
        `${removedColour} is still in ${JSON.stringify(app.prefs().savedSwatches.slice(-3))}`,
      );
    }

    // Enter in a value box is the keyboard equivalent of picking a swatch.
    reopenColourField();
    await wait(120);
    const hexBox = popover.querySelector('.cp-hex');
    hexBox.focus();
    hexBox.value = '#3c6e47';
    hexBox.dispatchEvent(new win.Event('input', { bubbles: true }));
    hexBox.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(200);
    check('pressing Enter on a typed hex closes the picker', pickerOnScreen() === false);
    check(
      'and commits that colour',
      layerByRole('body').style.colour.toLowerCase().startsWith('#3c6e47'),
      layerByRole('body').style.colour,
    );

    // The square is a CONTINUOUS control: you drag it until it looks right, so
    // it must not close under you mid-gesture.
    reopenColourField();
    await wait(120);
    const svField = popover.querySelector('.cp-field');
    svField.setPointerCapture = () => {};
    svField.releasePointerCapture = () => {};
    const svBox = svField.getBoundingClientRect();
    const svEvent = (type, x, y) =>
      svField.dispatchEvent(new win.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 3 }));
    svEvent('pointerdown', svBox.left + 10, svBox.top + 10);
    svEvent('pointermove', svBox.left + 50, svBox.top + 40);
    svEvent('pointerup', svBox.left + 50, svBox.top + 40);
    await wait(180);
    check('dragging the saturation square does NOT close the picker', pickerOnScreen() === true);

    // (a) the ✕ button
    popover.querySelector('.cp-done').click();
    await wait(150);
    check('the close button closes the picker', pickerOnScreen() === false);

    // --- dismissal, from every route out of the picker ---------------------
    // The reported bug was "the colour panel does not close". Each of these is
    // a separate code path in ui/colour-picker.js and each has broken at least
    // once, so each gets its own check.

    // (a) clicking the swatch that opened it toggles it shut. It is closed
    // after the check above, so open it first — this is a toggle test, not an
    // open test.
    reopenColourField();
    await wait(120);
    const openField = doc.querySelector('#panel-inspector .colour-field');
    openField.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
    openField.click();
    await wait(120);
    check('clicking the swatch again closes the picker', pickerOnScreen() === false);

    // (b) Escape
    reopenColourField();
    await wait(120);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(120);
    check('escape closes the picker', pickerOnScreen() === false);

    // (c) clicking away, on the canvas, which stops propagation of its own
    reopenColourField();
    await wait(120);
    const canvasElement = doc.getElementById('canvas');
    canvasElement.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 7 }));
    // The pointerup matters: without it the drag state machine stays "busy" and
    // editor.js stops refreshing the panels, which would make check (e) below
    // fail for a reason that has nothing to do with the picker.
    canvasElement.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, pointerId: 7 }));
    await wait(120);
    check('clicking the canvas closes the picker', pickerOnScreen() === false);

    // (d) the editor's own dismiss action (Escape while the canvas has focus)
    reopenColourField();
    await wait(120);
    app.actions.dismiss();
    await wait(120);
    check('the editor dismiss action closes the picker', pickerOnScreen() === false);

    // (e) and the panel behind it is still alive. A picker that closed while a
    // store transaction was still open used to freeze this panel silently.
    app.store.clearSelection();
    app.renderNow();
    await wait(120);
    app.renderNow();
    const marker = '#0a0b0c';
    app.store.setPageOverride(app.store.activeHandoutId, { background: marker });
    await wait(150);
    app.renderNow();
    await wait(120);
    app.renderNow();
    check(
      'the properties panel still refreshes after the picker has been used',
      doc.querySelector('#panel-inspector .colour-field')?.textContent.toLowerCase().includes(marker),
      doc.querySelector('#panel-inspector .colour-field')?.textContent ?? 'no field',
    );
    app.store.undo();
    app.store.select(layerByRole('body').id);
    app.renderNow();
    await wait(60);
  }

  /**
   * Leaves the picker OPEN on whichever colour field the inspector is showing.
   *
   * Clicking the swatch is a toggle, so a single click on an already-open
   * picker closes it. Checking first is not optional: doing it blind left the
   * picker shut and the checks that followed were typing into a hidden popover
   * and reporting nothing, which looked exactly like a broken commit.
   */
  function reopenColourField() {
    const field = doc.querySelector('#panel-inspector .colour-field');
    if (pickerOnScreen()) {
      field.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
      field.click(); // toggles it shut
    }
    field.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
    field.click();
  }
  app.store.undo();
  app.store.undo();

  // --- 15. export ----------------------------------------------------------

  const exportScene = app.getScenes().find((entry) => entry.handout.id === app.store.activeHandoutId);
  const at1x = app.renderArtboard(exportScene, { scale: 1 });
  check(
    'an exported artboard is its true size, not the viewport size',
    at1x.width === exportScene.handout.size.width && at1x.height === exportScene.handout.size.height,
    `${at1x.width}x${at1x.height} vs ${exportScene.handout.size.width}x${exportScene.handout.size.height}`,
  );

  const at2x = app.renderArtboard(exportScene, { scale: 2 });
  check('2x doubles both dimensions', at2x.width === at1x.width * 2 && at2x.height === at1x.height * 2);

  // Zoom must not reach the export. Render, zoom a long way, render again.
  const inkBefore = app.inkCoverage(at1x);
  app.camera.setZoomAtScreen(400, 400, 4);
  app.renderNow();
  const afterZoom = app.renderArtboard(exportScene, { scale: 1 });
  const inkAfter = app.inkCoverage(afterZoom);
  check(
    'zoom level does not affect the exported pixels',
    afterZoom.width === at1x.width && Math.abs(inkAfter.ratio - inkBefore.ratio) < 0.002,
    `ink ${inkBefore.ratio.toFixed(5)} -> ${inkAfter.ratio.toFixed(5)}`,
  );
  app.actions.zoomToFit();

  check('the exported artboard actually has ink on it', inkBefore.ratio > 0.005, `${inkBefore.ratio.toFixed(4)}`);

  // The font check that matters: the same words in a host face and in the
  // fallback must not produce the same pixels. If they did, the export would be
  // silently falling back and nobody would know.
  const fontReport = await app.ensureFontsReady([exportScene]);
  check(
    'every font this document uses is loaded before rasterising',
    fontReport.ready === true,
    `unavailable: ${fontReport.unavailable.map((entry) => entry.label).join(', ')}`,
  );

  const bodyLayer = layerByRole('body');
  const withFace = layerByRole('title').style.fontFaceId;
  if (withFace) {
    const inFace = app.inkCoverage(app.renderArtboard(exportScene, { scale: 1 }));
    app.store.setStyleOverride(app.store.activeHandoutId, layerByRole('title').id, {
      fontFaceId: undefined,
      fontFaceLabel: '',
    });
    app.renderNow();
    const fallbackScene = app.getScenes().find((entry) => entry.handout.id === app.store.activeHandoutId);
    const inFallback = app.inkCoverage(app.renderArtboard(fallbackScene, { scale: 1 }));
    check(
      'the export renders in the chosen host face, not a fallback',
      Math.abs(inFace.ratio - inFallback.ratio) > 0.0002,
      `host face ink ${inFace.ratio.toFixed(6)} vs fallback ${inFallback.ratio.toFixed(6)} — ` +
        'identical would mean the host face never reached the canvas',
    );
    app.store.undo();
  } else {
    check('the export renders in the chosen host face, not a fallback', false, 'no face was set to compare');
  }

  const transparentCanvas = app.renderArtboard(exportScene, { scale: 1, transparent: true });
  const corner = transparentCanvas.getContext('2d').getImageData(1, 1, 1, 1).data;
  check('a transparent export leaves the page alpha at zero', corner[3] === 0, `alpha ${corner[3]}`);
  check('a normal export paints the page', at1x.getContext('2d').getImageData(1, 1, 1, 1).data[3] === 255);
  check('body layer still resolves after all that', Boolean(bodyLayer));

  // --- 16. persistence, across a real reload -------------------------------

  const marker = `Saved at ${Date.now()}`;
  app.store.updateHandout(app.store.activeHandoutId, { name: marker }, 'rename handout');
  const savedOk = await app.autosave.saveNow();
  check('autosave reports a successful write', savedOk === true);

  const bundle = await app.buildProject();
  check('a project bundle carries the document', bundle.document.handouts.length === app.store.handouts.length);
  check('a project bundle carries the camera', Number.isFinite(bundle.view?.zoom));

  const projectModule = await import('/js/storage/project.js');
  const file = await projectModule.projectToFile(bundle);
  check('a project serialises to a file', file.size > 500, `${file.size} bytes`);
  const reread = await projectModule.projectFromFile(new File([file], 'x.json'));
  check(
    'and reads back with the same handouts',
    reread?.document.handouts.length === bundle.document.handouts.length,
  );

  // The real test: reload the editor WITHOUT ?fresh and see the work come back.
  iframe.src = '/editor.html';
  await waitForBoot();
  const reloaded = iframe.contentWindow.scriptorium;
  check(
    'work survives closing and reopening the tab',
    Boolean(reloaded?.store.handouts.some((handout) => handout.name === marker)),
    `handouts after reload: ${reloaded?.store.handouts.map((handout) => handout.name).join(', ')}`,
  );

  // Preferences, read from the RELOADED editor's own module instance — a fresh
  // process that has just read IndexedDB from cold, which is the only way to
  // show that favourites and swatches really went to disk.
  await reloaded.loadPrefs();
  const after = reloaded.prefs();
  check(
    'saved swatches survive the reload',
    after.savedSwatches.some((entry) => entry.toLowerCase().startsWith('#1188cc')),
    `${after.savedSwatches.length} swatches: ${after.savedSwatches.slice(-3).join(', ')}`,
  );
  check(
    'favourite fonts survive the reload',
    favouriteToSurvive === null || after.favouriteFamilies.includes(favouriteToSurvive),
    `expected “${favouriteToSurvive}” among ${JSON.stringify(after.favouriteFamilies.slice(0, 4))}`,
  );

  // --- 17. nothing threw ---------------------------------------------------

  check('no uncaught errors in the editor', win.__selftestErrors === undefined || win.__selftestErrors.length === 0,
    (win.__selftestErrors ?? []).join(' | '));

  finish();
}

function finish() {
  const summary = `\nSELFTEST COMPLETE: ${passed} passed, ${failed} failed`;
  log.push(summary);
  results.textContent = log.join('\n');
  results.className = failed === 0 ? 'pass' : 'fail';
  window.__selftest = { passed, failed, log };
}

// Errors inside the iframe are collected so the last check can report them.
iframe.addEventListener('load', () => {
  const win = iframe.contentWindow;
  win.__selftestErrors = [];
  win.addEventListener('error', (event) => win.__selftestErrors.push(event.message));
  win.addEventListener('unhandledrejection', (event) => win.__selftestErrors.push(String(event.reason)));
});

main().catch((error) => {
  check('self-test ran to completion', false, `${error.message}\n${error.stack}`);
  finish();
});
