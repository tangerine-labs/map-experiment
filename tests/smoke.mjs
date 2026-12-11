// A smoke test of the viewer in a real browser. It opens the page, waits for
// the tiles of a few views, and checks that
//   - the ground, the buildings and the trees are drawn within the budget, with
//     every overlay on as well;
//   - a view is framed as its hash says, and a hash is read and written back;
//   - buildings and trees are hovered and clicked, a dot and an area of an
//     overlay are clicked, a dot behind a building is not, and a building in an
//     area shows the building first and the area below it;
//   - every overlay can be switched on and off, the names of areas are shown,
//     and the credits follow what is on;
//   - the trees can be switched off and buildings recoloured;
//   - night falls and lifts again, with the street lamps lit and lighting the walls;
//   - the keyboard, the double click and a drag move the view, and a drag
//     selects nothing;
//   - the details stay inside a phone's screen, and fingers move the view;
//   - nothing is drawn while nothing changes, by day or by night, the console
//     stays clean and no request goes to another server.
//
// Playwright is not a dependency of the project; npx fetches it for the run, and
// it drives the Chrome that is installed on the machine:
//
//   npm run dev                          (in another terminal)
//   npm run test:smoke [-- url] [-- --shots folder]
//
// `url` is where the viewer is served, http://localhost:5173 unless given.
// With --shots, screenshots are written to the folder.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// npx puts the package's folder first on the PATH; the script itself is outside it.
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.PATH.split(path.delimiter)[0], '..', 'playwright'));
const { screenPoint } = await import('../src/geo/view.js');

const PAGE = '/';
const MAX_CALLS = 300; // draw calls in a frame, the shadow map's included
const MAX_TRIANGLES = 4e6; // in a frame that does not draw the shadow map again
const MAX_OVERLAY_TRIANGLES = 2e5; // of those, the outlines of every overlay together

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args.splice(shotsAt, 2)[1] : null;
const base = (args[0] ?? 'http://localhost:5173').replace(/\/$/, '');

const VIEWS = {
  'inner-city': '#15.5/55.6790/12.5770/30/60',
  towers: '#15.2/55.6655/12.5340/-140/65',
  suburb: '#16/55.6450/12.4750/20/55',
  city: '#11.6/55.6761/12.5683/0/35',
};
const START = '#15.3/55.6632/12.5743/-17/60'; // a link from before the viewer was rewritten: zoom, latitude, longitude, bearing, pitch

const AREAS = ['districts', 'neighbourhoods', 'committees', 'voting', 'localplans'];
const POINTS = ['bins', 'bikeracks', 'lights', 'chargers', 'signals', 'toilets', 'playgrounds', 'dogs', 'waterpoints', 'monuments', 'recycling'];
const EVERY = [...AREAS, ...POINTS];

const failures = [];
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failures.push(text);
};

// Chrome without a window draws with WebGPU only when told that it may.
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] });
const errors = [];
const elsewhere = [];
const lampRequests = [];
const lightRequests = [];
const watch = (page) => {
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => !request.url().startsWith(base) && !request.url().startsWith('data:') && !request.url().startsWith('blob:') && elsewhere.push(request.url()));
  page.on('request', (request) => request.url().endsWith('lights.geojson') && lampRequests.push(request.url()));
  page.on('request', (request) => request.url().endsWith('lamps.bin') && lightRequests.push(request.url()));
};
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
watch(page);

// Wait until every tile and overlay asked for has arrived and been drawn.
const settledOn = (target) =>
  target.waitForFunction(
    () => {
      const app = window.app;
      if (!app) return false;
      const { coarse, detail } = app.buildings.count();
      const drawn = app.city.count();
      const trees = app.trees && app.trees.stats().cells.queued === 0;
      const ground = app.ground.count().overview && !app.terrain.count().loading;
      const { overlays, overlayErrors } = app.state.get();
      const overlaid = overlays.every((id) => app.overlays.get(id) || overlayErrors[id]);
      return trees && ground && overlaid && app.night.ready() && !coarse.loading && !detail.loading && drawn.coarse === coarse.loaded && drawn.detail === detail.loaded;
    },
    null,
    { timeout: 120000 },
  );
const settled = () => settledOn(page);
const frameOn = (target) => target.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const frame = () => frameOn(page);
const open = async (hash, target = page) => {
  await target.goto(`${base}${PAGE}${hash}`);
  await target.reload();
  await settledOn(target);
  await frameOn(target);
};
const shot = async (name, target = page) => {
  if (shots) await target.screenshot({ path: path.join(shots, `${name}.png`) });
};
// A frame that draws the shadow map again, and one that does not.
const measure = () =>
  page.evaluate(async () => {
    const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.app.sky.touch();
    window.app.invalidate();
    await next();
    const shadows = window.app.drawn();
    window.app.invalidate();
    await next();
    return { shadows, plain: window.app.drawn(), strength: window.app.sky.stats().strength, overlays: window.app.overlays.stats() };
  });
const switchOn = async (ids) => {
  await page.evaluate((list) => window.app.state.set({ overlays: list }), ids);
  await settled();
  await frame();
};
const detailsText = (target = page) => target.evaluate(() => (document.getElementById('details').hidden ? '' : document.getElementById('details').innerText));
const closeDetails = async () => {
  await page.click('#details .close');
  check(await page.evaluate(() => document.getElementById('details').hidden && window.app.state.get().selection === null), 'closing the details clears the selection');
};

if (shots) mkdirSync(shots, { recursive: true });

// --- The views, bare and with every overlay on ---------------------------------

for (const [name, hash] of Object.entries(VIEWS)) {
  await open(hash);
  // Without WebGPU three.js falls back to WebGL and says nothing: that is a failure here.
  if (name === 'inner-city') check(await page.evaluate(() => window.app.renderer.backend.isWebGPUBackend === true), 'the viewer draws with WebGPU');
  const tiles = await page.evaluate(() => window.app.city.count());
  check(tiles.coarse > 0, `${name}: buildings are drawn (${tiles.coarse} coarse and ${tiles.detail} detail tiles)`);
  const ground = await page.evaluate(() => ({ ...window.app.ground.count(), tiles: window.app.terrain.count().loaded }));
  check(ground.overview && ground.pictures === Math.min(ground.pictures, ground.tiles), `${name}: the ground is drawn with its picture (${ground.pictures} detailed pictures on ${ground.tiles} tiles)`);
  if (name !== 'city') check(ground.pictures > 0, `${name}: with detailed pictures near the camera`);
  if (name === 'towers') check(ground.steps[2] > 0 && (ground.steps[1] ?? 0) + ground.steps[2] === ground.tiles, `${name}: ground far from the eye is drawn from every second sample (${ground.steps[2]} of ${ground.tiles} tiles)`);
  if (name === 'suburb') {
    // Close to the ground, the tiles under the eye are drawn in full again, and then nothing more is drawn.
    await open('#17.6/55.6450/12.4750/20/50');
    const close = await page.evaluate(() => window.app.ground.count().steps);
    check(close[1] > 0, `seen from close by, the ground is drawn from every sample (${close[1]} tiles, ${close[2] ?? 0} further off from every second)`);
    await open(hash);
  }
  const bare = await measure();
  check(bare.shadows.shadows === bare.strength > 0 && !bare.plain.shadows, `${name}: shadows are ${bare.strength > 0 ? 'drawn when asked for, and not again' : 'not drawn from this far'}`);
  check(bare.plain.triangles > 50000, `${name}: ${bare.plain.calls} draw calls and ${bare.plain.triangles} triangles (${bare.shadows.calls} and ${bare.shadows.triangles} with the shadow map)`);
  await shot(name);

  await switchOn(EVERY);
  const full = await measure();
  check(full.shadows.calls <= MAX_CALLS, `${name}, every overlay on: ${full.shadows.calls} draw calls with the shadow map, ${full.plain.calls} without (budget ${MAX_CALLS})`);
  check(full.plain.triangles <= MAX_TRIANGLES, `${name}, every overlay on: ${full.plain.triangles} triangles (budget ${MAX_TRIANGLES}); ${full.shadows.triangles} with the shadow map`);
  // A dot is a square of two triangles; the budget is for the outlines, and the
  // overlays add nothing but the two.
  const added = full.plain.triangles - bare.plain.triangles;
  const ofDots = 2 * full.overlays.dots;
  check(
    full.overlays.triangles > 0 && full.overlays.triangles <= MAX_OVERLAY_TRIANGLES && added - ofDots <= MAX_OVERLAY_TRIANGLES && added <= full.overlays.triangles + ofDots,
    `${name}: the overlays add ${added} triangles and ${full.plain.calls - bare.plain.calls} draw calls: ${full.overlays.pieces} pieces of outline (${added - ofDots} triangles, budget ${MAX_OVERLAY_TRIANGLES}) and ${full.overlays.dots} dots (${ofDots} triangles)`,
  );
  await shot(`${name}-overlays`);
  if (name === 'city') {
    const names = await page.evaluate(() => [...document.querySelectorAll('.map-label')].filter((label) => label.style.visibility === 'visible').map((label) => label.textContent));
    check(names.length >= 5 && names.includes('Amager Øst'), `${name}: the areas are named (${names.length} names, such as ${names.slice(0, 3).join(', ')})`);
  }
  if (name === 'inner-city') {
    await page.waitForTimeout(400);
    const before = await page.evaluate(() => window.app.frames());
    await page.waitForTimeout(1000);
    check((await page.evaluate(() => window.app.frames())) === before, 'no frame is drawn while nothing changes, with every overlay on');
  }
}

// --- A link from before --------------------------------------------------------

await open(START);
const restored = await page.evaluate(() => ({ camera: window.app.state.get().camera, hash: location.hash }));
check(
  Math.abs(restored.camera.lat - 55.6632) < 1e-6 && Math.abs(restored.camera.lon - 12.5743) < 1e-6 && Math.abs(restored.camera.bearing + 17) < 1e-6 && Math.abs(restored.camera.pitch - 60) < 1e-6,
  'a hash of the old format sets the view',
);
await page.waitForTimeout(400);
check((await page.evaluate(() => location.hash)) === START, `and is written back unchanged (${await page.evaluate(() => location.hash)})`);
await shot('start');
const zoomed = await page.evaluate(() => {
  const before = window.app.state.get().camera.distance;
  document.querySelector('#zoom button').click();
  const closer = window.app.state.get().camera.distance;
  document.querySelector('#zoom button + button').click();
  return [before, closer, window.app.state.get().camera.distance];
});
check(Math.abs(zoomed[1] / zoomed[0] - 0.5) < 1e-6 && Math.abs(zoomed[2] / zoomed[0] - 1) < 1e-6, 'the zoom buttons halve and double the distance');
await page.evaluate(() => {
  location.hash = '#13/55.68/12.57';
});
await frame();
const short = await page.evaluate(() => window.app.state.get().camera);
check(short.pitch < 0.1 && Math.abs(short.bearing) < 1e-6 && Math.abs(short.lat - 55.68) < 1e-6, 'a hash without bearing and pitch looks straight down, north up');

// --- Back in the inner city: idle, framing, hover, click, colour modes ----------

await open(VIEWS['inner-city']);
const before = await page.evaluate(() => window.app.frames());
await page.waitForTimeout(1000);
check((await page.evaluate(() => window.app.frames())) === before, 'no frame is drawn while nothing changes');

// The framing: points on the ground are where screenPoint (geo/view.js) puts
// them for the hash's zoom, bearing and pitch.
const framing = await page.evaluate(() => {
  const { app } = window;
  const { camera: view, viewport } = app.state.get();
  const ground = (lon, lat) => {
    const [x, z] = app.frame.lonLatToLocal(lon, lat);
    return [x, app.terrain.heightAt(...app.frame.toUtm(x, z)), z];
  };
  const centre = ground(view.lon, view.lat);
  const perDegree = 111320;
  return {
    view,
    viewport,
    points: [[300, 0], [-300, 0], [0, 300], [0, -300], [600, 600]].map(([east, north]) => {
      const [x, y, z] = ground(view.lon + east / (perDegree * Math.cos((view.lat * Math.PI) / 180)), view.lat + north / perDegree);
      const seen = app.camera.position.clone().set(x, y, z).project(app.camera);
      return { offset: [east, north, y - centre[1]], at: [((seen.x + 1) / 2) * viewport.width, ((1 - seen.y) / 2) * viewport.height] };
    }),
  };
});
const off = Math.max(
  ...framing.points.map(({ offset, at }) => {
    const [x, y] = screenPoint(framing.view, framing.viewport, offset);
    return Math.hypot(x - at[0], y - at[1]);
  }),
);
check(off < 3, `the view is framed as its hash says (furthest of five points ${off.toFixed(1)} px off)`);

// What is under a grid of points of the view, clear of the panels.
const scan = () =>
  page.evaluate(async () => {
    const { width, height } = window.app.state.get().viewport;
    const first = {};
    for (let y = 200; y < height - 100; y += 20) {
      for (let x = 300; x < width - 320; x += 20) {
        const { hit, areas, point } = await window.app.selection.whatIsAt(x, y);
        if (hit) first[hit.kind] ??= { x, y, id: hit.id };
        else if (!point && areas.length) first.ground ??= { x, y, areas: areas.map((area) => area.id) };
      }
    }
    return first;
  });
const found = await scan();

const spot = found.building ?? null;
check(spot !== null, 'a building is found under a point of the view');
if (spot) {
  await page.mouse.move(spot.x, spot.y);
  await frame();
  const hover = await page.evaluate(() => window.app.state.get().hover);
  check(hover?.kind === 'building' && hover.id === spot.id, 'the building under the pointer is the hovered one');
  // What a pick costs as the pointer moves over the buildings: every move lights
  // another one up, so a frame is drawn each time, as when a person does it. The
  // budget is a quarter of a frame, 4 ms, and it is for the usual pick: the median.
  // A pick that waited for the frame drawn before it took 11 to 13 ms every time,
  // and the median catches that. On a quiet machine 19 in 20 are within 3 ms too,
  // but a video call on the same graphics card took that to 5 and to 10 ms in
  // some runs with the median still at 2.4, so of those it is asked only that
  // they stay within one frame, 16.7 ms. The slowest pick alone says nothing,
  // and is printed.
  await page.evaluate(() => {
    const times = [];
    let last = window.app.picking.lastTime();
    const collect = () => {
      const time = window.app.picking.lastTime();
      if (time !== last) times.push((last = time));
      window.pickTimes = times;
      if (times.length < 1000) requestAnimationFrame(collect);
    };
    requestAnimationFrame(collect);
  });
  const framesBefore = await page.evaluate(() => window.app.frames());
  for (let i = 0; i < 150; i++) await page.mouse.move(400 + ((i * 37) % 700), 200 + ((i * 53) % 500));
  await frame();
  const picks = await page.evaluate(() => window.pickTimes.splice(0, Infinity, ...Array(1000)).sort((x, y) => x - y));
  const framesDrawn = (await page.evaluate(() => window.app.frames())) - framesBefore;
  const [median, p95, slowest] = [picks[picks.length >> 1], picks[Math.floor(picks.length * 0.95)], picks.at(-1)];
  check(picks.length >= 50 && framesDrawn >= 50, `the pointer was looked under ${picks.length} times as it moved, while ${framesDrawn} frames were drawn`);
  check(median <= 4 && p95 <= 16.7, `finding what is under it took ${median.toFixed(2)} ms (median; budget 4 ms) and ${p95.toFixed(2)} ms (19 in 20; budget one frame, 16.7 ms). The slowest took ${slowest.toFixed(2)} ms`);
  await page.mouse.move(spot.x, spot.y);
  await frame();
  await page.mouse.click(spot.x, spot.y);
  await page.waitForSelector('#details:not([hidden])', { timeout: 10000 }).catch(() => {});
  const text = await detailsText();
  check(/Footprint/.test(text) && /View on OpenStreetMap/.test(text), 'clicking it shows its details');
  check((await page.evaluate(() => window.app.state.get().selection?.highlight?.id)) === spot.id, 'and lights it up');
  await shot('details-building');
  await closeDetails();
}

const tree = found.tree ?? null;
check(tree !== null, 'a tree is found under a point of the view');
if (tree) {
  await page.mouse.move(tree.x, tree.y);
  await frame();
  const hover = await page.evaluate(() => window.app.state.get().hover);
  check(hover?.kind === 'tree' && hover.id === tree.id, 'the tree under the pointer is the hovered one');
  await page.mouse.click(tree.x, tree.y);
  await frame();
  const text = await detailsText();
  check(/Municipal tree/.test(text) && /Kind/.test(text) && !/Footprint/.test(text), 'clicking it shows its details, and not a building\'s');
  const highlight = await page.evaluate(() => window.app.state.get().selection?.highlight);
  check(highlight?.kind === 'tree' && highlight.id === tree.id, 'and lights it up');
  await shot('details-tree');

  // The switch takes the trees away, from the picture and from under the pointer.
  await page.evaluate(() => document.querySelectorAll('details.group').forEach((group) => (group.open = true)));
  const withTrees = await page.evaluate(() => window.app.drawn().triangles);
  await page.getByLabel('Municipal trees').uncheck();
  await frame();
  await page.evaluate(() => window.app.invalidate());
  await frame();
  const without = await page.evaluate(() => window.app.drawn().triangles);
  check(without < withTrees, `switching the trees off draws fewer triangles (${withTrees} to ${without})`);
  check((await page.evaluate(async ([x, y]) => (await window.app.picking.at(x, y))?.kind, [tree.x, tree.y])) !== 'tree', 'and no tree is found where one was');
  await shot('trees-off');
  await page.getByLabel('Municipal trees').check();
  await frame();
  await page.evaluate(() => window.app.invalidate());
  await frame();
  check((await page.evaluate(() => window.app.drawn().triangles)) === withTrees, 'switching them on brings them back');
  await closeDetails();
}

const modes = await page.evaluate(() => [...document.getElementById('mode').options].map((option) => option.value));
check(modes.length === 8, `the menu offers ${modes.length} colour modes`);
for (const mode of modes) {
  await page.selectOption('#mode', mode);
  await frame();
  const legendShown = await page.evaluate(() => !document.getElementById('legend').hidden);
  check(legendShown === (mode !== 'plain'), `${mode}: ${mode === 'plain' ? 'no legend' : 'legend shown'}`);
  await shot(`mode-${mode}`);
}
await page.selectOption('#mode', 'plain');

// --- The overlays: each switch, the credits, and clicks -------------------------

await page.evaluate(() => document.querySelectorAll('details.group').forEach((group) => (group.open = true)));
const switches = await page.evaluate(() => [...document.querySelectorAll('#overlays .overlay label')].map((label) => label.textContent));
check(switches.length === EVERY.length + 1 && switches[5] === 'Municipal trees', `the panel has a switch for the trees and for each of ${EVERY.length} overlays`);
const aboutTrees = await page.evaluate(() => document.querySelectorAll('#overlays .overlay')[5].querySelector('.about')?.textContent ?? '');
check(/genus/.test(aboutTrees) && /kind/.test(aboutTrees), `and says what the trees' colours mean (${aboutTrees})`);
const creditsBare = await page.evaluate(() => document.getElementById('credits').innerText);
check(/Højdemodel/.test(creditsBare) && /OpenStreetMap/.test(creditsBare) && /BBR/.test(creditsBare) && !/Districts/.test(creditsBare), 'the credits name the base data');
check(creditsBare.match(/Højdemodel/g).length === 1 && /Højdemodel, © Danmarks Meteorologiske Institut, Kort og Grunddata/.test(creditsBare) && !/Klimadatastyrelsen/.test(creditsBare), 'and the height model once, with one owner');
for (const [i, id] of EVERY.entries()) {
  const box = page.locator('#overlays .overlay input').nth(i < AREAS.length ? i : i + 1);
  const count = () => page.evaluate(() => window.app.overlays.stats());
  const none = await count();
  await box.check();
  await settled();
  await frame();
  const on = await count();
  const drawnNow = AREAS.includes(id) ? on.pieces > none.pieces : on.dots > none.dots;
  const credited = await page.evaluate(() => document.getElementById('credits').innerText.includes('© Københavns Kommune, CC'));
  await shot(`overlay-${id}`);
  await box.uncheck();
  await frame();
  const gone = await count();
  check(drawnNow && credited && gone.pieces === none.pieces && gone.dots === none.dots, `${id}: switched on (${AREAS.includes(id) ? `${on.pieces - none.pieces} pieces of outline` : `${on.dots - none.dots} dots`}), credited, and off again`);
}
check((await page.evaluate(() => document.getElementById('credits').innerText)) === creditsBare, 'with every overlay off the credits are the base data\'s again');

// A dot: the one found is the one clicked on, and a dot behind a building is not found.
await switchOn(['bikeracks', 'lights']);
const dots = await page.evaluate(async () => {
  const { app } = window;
  const { width, height } = app.state.get().viewport;
  const at = app.camera.position.clone();
  const result = { clear: null, behind: null, hidden: 0 };
  for (const id of ['bikeracks', 'lights']) {
    const { positions } = app.overlays.get(id);
    for (let i = 0; i < positions.length && !(result.clear && result.behind); i += 3) {
      at.set(positions[i], positions[i + 1], positions[i + 2]);
      const depth = -at.clone().applyMatrix4(app.camera.matrixWorldInverse).z;
      at.project(app.camera);
      const x = ((at.x + 1) / 2) * width;
      const y = ((1 - at.y) / 2) * height - 3; // a dot stands above its spot
      if (!(depth > 0) || x < 300 || x > width - 320 || y < 200 || y > height - 100) continue;
      const here = await app.selection.whatIsAt(x, y);
      if (here.depth < depth - 20) {
        // Something stands well in front of this dot.
        result.hidden++;
        if (here.point?.id !== id || here.point.index !== i / 3) result.behind ??= { x, y, id, hit: here.hit?.kind ?? null };
        else result.wrong = { x, y, id };
      } else if (here.point?.id === id && here.point.index === i / 3) {
        result.clear ??= { x, y, id, index: i / 3 };
      }
    }
  }
  return result;
});
check(dots.clear !== null, 'a dot is found under the pointer');
check(dots.behind !== null && !dots.wrong, `a dot behind a building is not (${dots.hidden} looked at)`);
if (dots.clear) {
  await page.mouse.click(dots.clear.x, dots.clear.y);
  await frame();
  const text = await detailsText();
  check(dots.clear.id === 'bikeracks' ? /Bike racks\s+Bike rack/.test(text) : /Street lights\s+Street light/.test(text), 'clicking a dot shows its details');
  check(await page.evaluate(() => window.app.state.get().selection?.marker?.length === 3 && window.app.state.get().selection.highlight === null), 'and rings it');
  await shot('details-dot');
  await closeDetails();
}

// An area, and a building in an area.
await switchOn(['districts', 'localplans']);
const within = await scan();
check(Boolean(within.ground), 'open ground inside an area is found');
if (within.ground) {
  await page.mouse.click(within.ground.x, within.ground.y);
  await frame();
  const sections = await page.evaluate(() => [...document.querySelectorAll('#details section')].map((section) => ({ secondary: section.className === 'secondary', kicker: section.querySelector('.kicker')?.textContent ?? null })));
  check(sections.length === within.ground.areas.length && !sections[0].secondary && ['Districts', 'Local plans'].includes(sections[0].kicker), `clicking it shows the area${sections.length > 1 ? 's' : ''} (${sections.map((section) => section.kicker).join(', ')})`);
  await shot('details-area');
  await closeDetails();
}
if (within.building) {
  await page.mouse.click(within.building.x, within.building.y);
  await page.waitForSelector('#details:not([hidden])', { timeout: 10000 }).catch(() => {});
  const sections = await page.evaluate(() => [...document.querySelectorAll('#details section')].map((section) => ({ secondary: section.className === 'secondary', text: section.innerText })));
  check(
    sections.length >= 2 && !sections[0].secondary && /Footprint/.test(sections[0].text) && sections.slice(1).every((section) => section.secondary) && sections.some((section) => /^Districts/.test(section.text)),
    `a building in a district shows the building first and the areas below it (${sections.length} sections)`,
  );
  await shot('details-building-in-area');
  // An overlay that is switched off takes what was shown of it along.
  await switchOn([]);
  check((await detailsText()) === '', 'switching the overlays off closes what was shown of them');
}

// Names, close up and from a low angle: some stand behind buildings and are left out.
await switchOn(['neighbourhoods', 'voting']);
await page.evaluate(() => window.app.state.set({ camera: { ...window.app.state.get().camera, pitch: 78 } }));
await settled();
await frame();
await page.waitForTimeout(600);
const naming = await page.evaluate(() => {
  const labels = [...document.querySelectorAll('.map-label')];
  return { all: labels.length, shown: labels.filter((label) => label.style.visibility === 'visible').length, looks: window.app.overlays.stats().looks };
});
check(naming.shown > 0 && naming.looks > 0, `from a low angle ${naming.shown} of ${naming.all} names are shown`);
await shot('labels-low');
const idle = await page.evaluate(() => window.app.frames());
await page.waitForTimeout(1000);
check((await page.evaluate(() => window.app.frames())) === idle, 'and no frame is drawn for them while nothing changes');

// --- Keys, the double click and a drag -----------------------------------------

await open(VIEWS['inner-city']);
const viewNow = (target = page) => target.evaluate(() => window.app.state.get().camera);
const atRest = async (target = page) => {
  await target.waitForTimeout(500); // the controls ease to a stop
  await frameOn(target);
};
// What a key or a gesture did to the view.
const change = async (act, target = page) => {
  const from = await viewNow(target);
  await act();
  await atRest(target);
  const to = await viewNow(target);
  const turn = ((to.bearing - from.bearing + 540) % 360) - 180;
  return { east: (to.lon - from.lon) * 111320 * Math.cos((from.lat * Math.PI) / 180), north: (to.lat - from.lat) * 111320, zoom: Math.log2(from.distance / to.distance), turn, tilt: to.pitch - from.pitch };
};
const still = ({ east, north, zoom, turn, tilt }, ...but) => Object.entries({ move: Math.hypot(east, north) / 50, zoom, turn, tilt }).every(([name, value]) => but.includes(name) || Math.abs(value) < 0.02);

await page.keyboard.press('Tab');
const focus = await page.evaluate(() => {
  const canvas = document.getElementById('scene');
  return { on: document.activeElement === canvas, shown: canvas.matches(':focus-visible') && getComputedStyle(canvas).outlineStyle !== 'none' };
});
check(focus.on && focus.shown, 'the first tab stop is the map, and it shows that it has the focus');
await shot('focus');
const right = await change(() => page.keyboard.press('ArrowRight'));
const up = await change(() => page.keyboard.press('ArrowUp'));
// The view looks north-east by east: right is south-east of it, and up is ahead.
check(right.east > 20 && right.north < -10 && up.east > 20 && up.north > 20 && still(right, 'move') && still(up, 'move'), `the arrow keys move the view (${Math.hypot(right.east, right.north).toFixed(0)} m to the right, ${Math.hypot(up.east, up.north).toFixed(0)} m ahead)`);
const undone = await change(async () => {
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowDown');
});
check(Math.hypot(undone.east + right.east + up.east, undone.north + right.north + up.north) < 0.5, 'and back again');
const turned = await change(() => page.keyboard.press('Shift+ArrowRight'));
const tilted = await change(() => page.keyboard.press('Shift+ArrowUp'));
check(Math.abs(turned.turn - 15) < 0.01 && still(turned, 'turn') && Math.abs(tilted.tilt - 10) < 0.01 && still(tilted, 'tilt'), 'with shift they turn it by 15 degrees and tilt it by 10');
await page.keyboard.press('Shift+ArrowLeft');
await page.keyboard.press('Shift+ArrowDown');
const closer = await change(() => page.keyboard.press('+'));
const further = await change(() => page.keyboard.press('-'));
check(Math.abs(closer.zoom - 1) < 1e-6 && Math.abs(further.zoom + 1) < 1e-6 && still(closer, 'zoom'), 'plus and minus zoom by a level');
await page.focus('#mode');
const elsewhereKeyed = await change(() => page.keyboard.press('ArrowUp'));
check(still(elsewhereKeyed), 'the keys are the map\'s only while it has the focus');
await page.selectOption('#mode', 'plain');

// The place double-clicked stays under the pointer while the view comes a level closer.
const clicked = { x: 1000, y: 300 };
const place = await page.evaluate(async ({ x, y }) => window.app.projector.place(x, y, await window.app.picking.depthAt(x, y)), clicked);
const doubled = await change(() => page.mouse.dblclick(clicked.x, clicked.y));
const now = await page.evaluate((at) => {
  const { width, height } = window.app.state.get().viewport;
  const seen = window.app.camera.position.clone().set(...at).project(window.app.camera);
  return [((seen.x + 1) / 2) * width, ((1 - seen.y) / 2) * height];
}, place);
check(Math.abs(doubled.zoom - 1) < 1e-6 && Math.hypot(now[0] - clicked.x, now[1] - clicked.y) < 6, `a double click comes a level closer to the place clicked (it is ${Math.hypot(now[0] - clicked.x, now[1] - clicked.y).toFixed(1)} px from the pointer afterwards)`);
await page.keyboard.press('Escape');
const out = await change(async () => {
  await page.keyboard.down('Shift');
  await page.mouse.dblclick(clicked.x, clicked.y);
  await page.keyboard.up('Shift');
});
check(Math.abs(out.zoom + 1) < 1e-6, 'and with shift a level back');
await page.keyboard.press('Escape');
await frame();

// A drag moves the view and selects nothing, on a building as anywhere.
const grab = (await scan()).building;
if (grab) {
  const dragged = await change(async () => {
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 60, grab.y + 40, { steps: 6 });
    await page.mouse.up();
  });
  check(Math.hypot(dragged.east, dragged.north) > 10 && still(dragged, 'move'), `a drag moves the view (${Math.hypot(dragged.east, dragged.north).toFixed(0)} m)`);
  check(await page.evaluate(() => window.app.state.get().selection === null && document.getElementById('details').hidden), 'and does not open the details of the building it started on');
} else {
  check(false, 'a building to drag from is found');
}
const spun = await change(async () => {
  await page.mouse.move(700, 500);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(760, 520, { steps: 6 });
  await page.mouse.up({ button: 'right' });
});
check(Math.abs(spun.turn) > 5 && Math.abs(spun.tilt) > 1 && still(spun, 'turn', 'tilt'), `a drag with the right button turns and tilts it (${spun.turn.toFixed(0)} and ${spun.tilt.toFixed(0)} degrees)`);

// --- A phone ------------------------------------------------------------------

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
watch(phone);
await open(VIEWS['inner-city'], phone);
check(await phone.evaluate(() => !document.getElementById('panel').open), 'on a phone the panel starts folded away');
await shot('phone', phone);
const tap = await phone.evaluate(async () => {
  const { width, height } = window.app.state.get().viewport;
  for (let y = 120; y < height - 120; y += 15) {
    for (let x = 40; x < width - 40; x += 15) if ((await window.app.picking.at(x, y))?.kind === 'building') return { x, y };
  }
  return null;
});
if (tap) {
  await phone.evaluate(() => window.app.state.set({ overlays: ['districts'] }));
  await settledOn(phone);
  await phone.mouse.click(tap.x, tap.y);
  await phone.waitForSelector('#details:not([hidden])', { timeout: 10000 }).catch(() => {});
  const box = await phone.evaluate(() => {
    const { left, top, right, bottom } = document.getElementById('details').getBoundingClientRect();
    return { left, top, right, bottom, width: innerWidth, height: innerHeight };
  });
  check(box.left >= 0 && box.top >= 0 && box.right <= box.width && box.bottom <= box.height && box.bottom > box.top, `and the details of a tapped building stay on the screen (${Math.round(box.right - box.left)} x ${Math.round(box.bottom - box.top)} px)`);
  await shot('phone-details', phone);
  await phone.click('#panel > summary');
  const panel = await phone.evaluate(() => {
    const { left, top, right, bottom } = document.getElementById('panel').getBoundingClientRect();
    return { open: document.getElementById('panel').open, inside: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight };
  });
  check(panel.open && panel.inside, 'the panel unfolds inside the screen');
  await shot('phone-panel', phone);
} else {
  check(false, 'a building is found on the phone\'s screen');
}

// Fingers, sent to the browser as touches. A real hand is not this steady.
const touches = await phone.context().newCDPSession(phone);
const send = (type, points) => touches.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
const gesture = async (...steps) => {
  await send('touchStart', steps[0]);
  for (let k = 1; k < steps.length; k++) {
    for (let i = 1; i <= 8; i++) await send('touchMove', steps[k].map(([x, y], f) => [steps[k - 1][f][0] + ((x - steps[k - 1][f][0]) * i) / 8, steps[k - 1][f][1] + ((y - steps[k - 1][f][1]) * i) / 8]));
  }
  await send('touchEnd', []);
};
await phone.evaluate(() => {
  document.getElementById('panel').open = false; // it lies over the map
  window.app.state.set({ selection: null, overlays: [] });
});
const slid = await change(() => gesture([[200, 400]], [[260, 460]]), phone);
check(Math.hypot(slid.east, slid.north) > 10 && still(slid, 'move') && (await phone.evaluate(() => window.app.state.get().selection === null)), `one finger moves the view (${Math.hypot(slid.east, slid.north).toFixed(0)} m) and selects nothing`);
const pinched = await change(() => gesture([[150, 400], [250, 400]], [[100, 400], [300, 400]]), phone);
check(Math.abs(pinched.zoom - 1) < 0.05 && still(pinched, 'zoom'), `two fingers moving apart to twice as far zoom in a level (${pinched.zoom.toFixed(2)})`);
const raised = await change(() => gesture([[150, 400], [250, 400]], [[150, 340], [250, 340]]), phone);
check(raised.tilt > 5 && still(raised, 'tilt'), `two fingers moving up tilt the view (${raised.tilt.toFixed(0)} degrees)`);
const around = (degrees) => [-1, 1].map((side) => [200 + side * 60 * Math.cos((degrees * Math.PI) / 180), 400 + side * 60 * Math.sin((degrees * Math.PI) / 180)]);
const twisted = await change(() => gesture(around(0), around(10), around(20), around(30)), phone);
check(twisted.turn < -15 && twisted.turn > -25 && still(twisted, 'turn'), `two fingers turning 30 degrees about each other turn the map with them (${twisted.turn.toFixed(0)} degrees, the first 10 not counted)`);

// --- Night ---------------------------------------------------------------------

// The light changes, the lamps are fetched and their pools drawn, and then
// nothing moves. The colour modes go on working, and day comes back.
lampRequests.length = 0;
lightRequests.length = 0;
await open(VIEWS['inner-city']);
await page.mouse.move(120, 60); // over the panel, so that nothing is hovered
await page.evaluate(() => window.app.invalidate()); // a frame that does not draw the shadow map again
await frame();
const brightness = () =>
  page.evaluate(() => {
    const { width, height } = window.app.state.get().viewport;
    // Draw and copy in one go: the canvas does not keep what it has shown.
    window.app.renderer.render(window.app.scene, window.app.camera);
    const canvas = window.app.renderer.domElement;
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
    copy.drawImage(canvas, 0, 0);
    const pixels = copy.getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4 * 97) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
    return { mean: sum / (3 * Math.ceil(pixels.length / (4 * 97))), width, height };
  });
const dayLight = await brightness();
const dayDrawn = await page.evaluate(() => window.app.drawn());
check(lampRequests.length === 0 && lightRequests.length === 0, 'the street lamps are not fetched by day');
check(await page.evaluate(() => window.app.sky.preset() === 'day' && !window.app.state.get().night), 'the viewer opens by day');

await page.check('#night input');
await settled();
await frame();
const night = await page.evaluate(() => ({ state: window.app.state.get().night, preset: window.app.sky.preset(), stats: window.app.night.stats(), sky: window.app.sky.stats(), url: location.search + location.hash, drawn: window.app.drawn() }));
check(night.state === true && night.preset === 'night', 'the switch makes it night');
check(/[?&]night=1/.test(night.url) && night.url.includes('#15.5/'), `and the URL keeps it beside the view (${night.url})`);
check(lampRequests.length === 1, 'the street lamps are fetched once');
// The dots of the overlay are made from the same reading of the file.
await switchOn(['lights']);
const both = await page.evaluate(() => ({ dots: window.app.overlays.stats().dots, pools: window.app.night.stats().lamps.pools, lamps: window.app.night.stats().lamps.lamps }));
check(lampRequests.length === 1 && both.dots === both.lamps && both.pools > 100, `and not again for the overlay of street lights: ${both.dots} dots and ${both.pools} pools from one file`);
await shot('night-lights');
await switchOn([]);
check(night.stats.lamps?.lamps > 20000 && night.stats.lamps.pools > 100 && night.stats.lamps.pools < night.stats.lamps.lamps, `pools of light are drawn under the lamps in view (${night.stats.lamps?.pools} of ${night.stats.lamps?.lamps})`);
const { pools, heads, masts, triangles: each } = night.stats.lamps;
const lampCalls = 1 + (heads > 0) + (masts > 0);
check(night.drawn.calls === dayDrawn.calls + lampCalls && night.drawn.triangles === dayDrawn.triangles + each.pool * pools + each.head * heads + each.mast * masts, `in ${lampCalls} draw calls more than by day (${night.drawn.calls}): the pools, and ${heads} heads and ${masts} masts of the lamps near the camera`);
check(heads > 0 && heads < pools && masts <= heads, 'the lamps themselves are drawn only where they are large enough to show');
// The lamps light the walls: the same picture without that light is darker.
check(lightRequests.length === 1 && night.stats.walls?.lamps === night.stats.lamps.lamps, `what stops the lamps' light is fetched once, for the same ${night.stats.walls?.lamps} lamps`);
const litWalls = await brightness();
await page.evaluate(() => window.app.city.setLampLight(null));
const unlitWalls = await brightness();
await page.evaluate(() => window.app.city.setLampLight(window.app.night.wallLight()));
check(litWalls.mean > unlitWalls.mean + 0.2, `the lamps light the walls (mean ${litWalls.mean.toFixed(2)} of 255 with their light on the buildings, ${unlitWalls.mean.toFixed(2)} without)`);
check(Math.abs((await brightness()).mean - litWalls.mean) < 0.01, 'and the light comes back as it was');
check(night.sky.strength === 0 && !night.drawn.shadows, 'no shadows are drawn at night');
check(night.stats.lastChange < 100, `the change took ${night.stats.lastChange.toFixed(0)} ms (budget 100 ms)`);
const nightLight = await brightness();
check(nightLight.mean < dayLight.mean / 2 && nightLight.mean > 8, `the picture is darker, and not black (mean ${dayLight.mean.toFixed(0)} of 255 by day, ${nightLight.mean.toFixed(0)} by night)`);
await shot('night');

const nightFrames = await page.evaluate(() => window.app.frames());
await page.waitForTimeout(1000);
check((await page.evaluate(() => window.app.frames())) === nightFrames, 'no frame is drawn at night while nothing changes');

for (const mode of modes) {
  await page.selectOption('#mode', mode);
  await frame();
  const legendShown = await page.evaluate(() => !document.getElementById('legend').hidden);
  check(legendShown === (mode !== 'plain'), `${mode} at night: ${mode === 'plain' ? 'no legend' : 'legend shown'}`);
  await shot(`night-mode-${mode}`);
}
check(await page.evaluate(() => window.app.night.stats().boost > 1 && /By night/.test(document.getElementById('legend').innerText)), 'in a colour mode the buildings get more light at night, and the legend says that its colours are the day\'s');
const coloured = await brightness();
await page.selectOption('#mode', 'height');
await frame();
check((await brightness()).mean !== coloured.mean, 'and buildings are recoloured at night');
await page.selectOption('#mode', 'plain');
await frame();
check(await page.evaluate(() => window.app.night.stats().boost === 1), 'and no more than the rest without one');

// The overlays by night: dimmed dots, outlines that can be seen, light names.
await switchOn(EVERY);
await page.mouse.move(120, 60);
const overlaid = await page.evaluate(() => {
  const name = document.querySelector('.map-label');
  const [red, green, blue] = getComputedStyle(name).color.match(/\d+/g).map(Number);
  return { night: document.documentElement.classList.contains('night'), ink: 0.2126 * red + 0.7152 * green + 0.0722 * blue, pools: window.app.night.stats().lamps.pools, ...window.app.overlays.stats() };
});
check(overlaid.night && overlaid.ink > 150, `by night the names are in light letters (brightness ${overlaid.ink.toFixed(0)} of 255)`);
check(overlaid.dots > 1000 && overlaid.pieces > 100 && overlaid.pools > 100, 'and every overlay is drawn together with the lamps\' light');
const lit = await brightness();
check(lit.mean < dayLight.mean / 2, `without lighting up the night (mean ${lit.mean.toFixed(0)} of 255 against ${nightLight.mean.toFixed(0)} without them)`);
await shot('night-overlays');
const overlaidFrames = await page.evaluate(() => window.app.frames());
await page.waitForTimeout(1000);
check((await page.evaluate(() => window.app.frames())) === overlaidFrames, 'and no frame is drawn at night with every overlay on while nothing changes');
await switchOn([]);

// A link with the night in it opens at night, at the same view.
await page.reload();
await settled();
await frame();
check(await page.evaluate(() => window.app.sky.preset() === 'night' && document.querySelector('#night input').checked && window.app.night.stats().lamps.pools > 100), 'a link with ?night=1 opens at night, lamps lit');

await page.uncheck('#night input');
await settled();
await frame();
const back = await page.evaluate(() => ({ preset: window.app.sky.preset(), url: location.search + location.hash, strength: window.app.sky.stats().strength }));
check(back.preset === 'day' && !/night/.test(back.url) && back.url.startsWith('#15.5/') && back.strength > 0, `switching back makes it day, shadows and all (${back.url})`);
await page.evaluate(() => window.app.invalidate());
await frame();
const dayAgain = await page.evaluate(() => window.app.drawn());
check(dayAgain.calls === dayDrawn.calls && dayAgain.triangles === dayDrawn.triangles, 'and draws what the day drew before');
const again = await brightness();
check(Math.abs(again.mean - dayLight.mean) < 0.01, `and the picture is the day's again (mean ${again.mean.toFixed(2)} against ${dayLight.mean.toFixed(2)})`);

check(errors.length === 0, `no errors in the console${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
check(elsewhere.length === 0, `no requests to other servers${elsewhere.length ? `: ${elsewhere.slice(0, 3).join(' ')}` : ''}`);

await browser.close();
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
console.log('all passed');
