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
//   - the details stay inside a phone's screen;
//   - nothing is drawn while nothing changes, the console stays clean and no
//     request goes to another server.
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

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
const elsewhere = [];
const watch = (page) => {
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => !request.url().startsWith(base) && !request.url().startsWith('data:') && !request.url().startsWith('blob:') && elsewhere.push(request.url()));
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
      return trees && ground && overlaid && !coarse.loading && !detail.loading && drawn.coarse === coarse.loaded && drawn.detail === detail.loaded;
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
  const tiles = await page.evaluate(() => window.app.city.count());
  check(tiles.coarse > 0, `${name}: buildings are drawn (${tiles.coarse} coarse and ${tiles.detail} detail tiles)`);
  const ground = await page.evaluate(() => ({ ...window.app.ground.count(), tiles: window.app.terrain.count().loaded }));
  check(ground.overview && ground.pictures === Math.min(ground.pictures, ground.tiles), `${name}: the ground is drawn with its picture (${ground.pictures} detailed pictures on ${ground.tiles} tiles)`);
  if (name !== 'city') check(ground.pictures > 0, `${name}: with detailed pictures near the camera`);
  const bare = await measure();
  check(bare.shadows.shadows === bare.strength > 0 && !bare.plain.shadows, `${name}: shadows are ${bare.strength > 0 ? 'drawn when asked for, and not again' : 'not drawn from this far'}`);
  check(bare.plain.triangles > 50000, `${name}: ${bare.plain.calls} draw calls and ${bare.plain.triangles} triangles (${bare.shadows.calls} and ${bare.shadows.triangles} with the shadow map)`);
  await shot(name);

  await switchOn(EVERY);
  const full = await measure();
  check(full.shadows.calls <= MAX_CALLS, `${name}, every overlay on: ${full.shadows.calls} draw calls with the shadow map, ${full.plain.calls} without (budget ${MAX_CALLS})`);
  check(full.plain.triangles <= MAX_TRIANGLES, `${name}, every overlay on: ${full.plain.triangles} triangles (budget ${MAX_TRIANGLES}); ${full.shadows.triangles} with the shadow map`);
  const added = full.plain.triangles - bare.plain.triangles;
  check(
    full.overlays.triangles > 0 && full.overlays.triangles <= MAX_OVERLAY_TRIANGLES && added <= MAX_OVERLAY_TRIANGLES,
    `${name}: the overlays add ${added} triangles and ${full.plain.calls - bare.plain.calls} draw calls: ${full.overlays.pieces} pieces of outline, ${full.overlays.dots} dots (budget ${MAX_OVERLAY_TRIANGLES} triangles)`,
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
  page.evaluate(() => {
    const { width, height } = window.app.state.get().viewport;
    const first = {};
    for (let y = 200; y < height - 100; y += 20) {
      for (let x = 300; x < width - 320; x += 20) {
        const { hit, areas, point } = window.app.selection.whatIsAt(x, y);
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
  const pickTime = await page.evaluate(() => window.app.picking.lastTime());
  check(pickTime < 4, `finding it took ${pickTime.toFixed(2)} ms (budget 4 ms)`);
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
  check((await page.evaluate(([x, y]) => window.app.picking.at(x, y)?.kind, [tree.x, tree.y])) !== 'tree', 'and no tree is found where one was');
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
const creditsBare = await page.evaluate(() => document.getElementById('credits').innerText);
check(/Højdemodel/.test(creditsBare) && /OpenStreetMap/.test(creditsBare) && /BBR/.test(creditsBare) && !/Districts/.test(creditsBare), 'the credits name the base data');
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
const dots = await page.evaluate(() => {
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
      const here = app.selection.whatIsAt(x, y);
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

// --- A phone ------------------------------------------------------------------

const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
watch(phone);
await open(VIEWS['inner-city'], phone);
check(await phone.evaluate(() => !document.getElementById('panel').open), 'on a phone the panel starts folded away');
await shot('phone', phone);
const tap = await phone.evaluate(() => {
  const { width, height } = window.app.state.get().viewport;
  for (let y = 120; y < height - 120; y += 15) {
    for (let x = 40; x < width - 40; x += 15) if (window.app.picking.at(x, y)?.kind === 'building') return { x, y };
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

check(errors.length === 0, `no errors in the console${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
check(elsewhere.length === 0, `no requests to other servers${elsewhere.length ? `: ${elsewhere.slice(0, 3).join(' ')}` : ''}`);

await browser.close();
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
console.log('all passed');
