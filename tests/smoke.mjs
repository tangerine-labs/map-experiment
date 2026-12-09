// A smoke test of the three.js viewer in a real browser: it opens /next.html,
// waits for the tiles of a few views, and checks that the ground, the buildings
// and the trees are drawn within the budget, that the view is framed as the
// legacy viewer frames it, that buildings and trees are hovered and clicked,
// that the trees can be switched off, that buildings are recoloured, that
// nothing is drawn while nothing changes, that the console stays clean and that
// no request leaves the server.
//
// Playwright is not a dependency of the project; npx fetches it for the run, and
// it drives the Chrome that is installed on the machine:
//
//   npm run dev                                                  (in another terminal)
//   npx --yes --package playwright node tests/smoke.mjs [url] [--shots folder]
//
// `url` is where the viewer is served, http://localhost:5173 unless given.
// With --shots, a screenshot of each view is written to the folder.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// npx puts the package's folder first on the PATH; the script itself is outside it.
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.PATH.split(path.delimiter)[0], '..', 'playwright'));
const { screenPoint } = await import('../src/next/geo/view.js');

const MAX_CALLS = 300; // draw calls in a frame, the shadow map's included
const MAX_TRIANGLES = 4e6; // in a frame that does not draw the shadow map again

const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args.splice(shotsAt, 2)[1] : null;
const base = (args[0] ?? 'http://localhost:5173').replace(/\/$/, '');

const VIEWS = {
  'inner-city': '#15.5/55.6790/12.5770/30/60',
  towers: '#15.2/55.6655/12.5340/-140/65',
  suburb: '#16/55.6450/12.4750/20/55',
  city: '#11.6/55.6761/12.5683/0/35',
};

const failures = [];
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failures.push(text);
};

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const elsewhere = [];
page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
page.on('pageerror', (error) => errors.push(String(error)));
page.on('request', (request) => !request.url().startsWith(base) && !request.url().startsWith('data:') && elsewhere.push(request.url()));

// Wait until every tile asked for has arrived and been drawn.
const settled = () =>
  page.waitForFunction(
    () => {
      const app = window.app;
      if (!app) return false;
      const { coarse, detail } = app.buildings.count();
      const drawn = app.city.count();
      const trees = app.trees && app.trees.stats().cells.queued === 0;
      const ground = app.ground.count().overview && !app.terrain.count().loading;
      return trees && ground && !coarse.loading && !detail.loading && drawn.coarse === coarse.loaded && drawn.detail === detail.loaded;
    },
    null,
    { timeout: 120000 },
  );
const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

if (shots) mkdirSync(shots, { recursive: true });
for (const [name, hash] of Object.entries(VIEWS)) {
  await page.goto(`${base}/next.html${hash}`);
  await page.reload();
  await settled();
  await frame();
  const tiles = await page.evaluate(() => window.app.city.count());
  check(tiles.coarse > 0, `${name}: buildings are drawn (${tiles.coarse} coarse and ${tiles.detail} detail tiles)`);
  const ground = await page.evaluate(() => ({ ...window.app.ground.count(), tiles: window.app.terrain.count().loaded }));
  check(ground.overview && ground.pictures === Math.min(ground.pictures, ground.tiles), `${name}: the ground is drawn with its picture (${ground.pictures} detailed pictures on ${ground.tiles} tiles)`);
  if (name !== 'city') check(ground.pictures > 0, `${name}: with detailed pictures near the camera`);
  // A frame that draws the shadow map again, and one that does not.
  const drawn = await page.evaluate(async () => {
    const next = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.app.sky.touch();
    window.app.invalidate();
    await next();
    const shadows = window.app.drawn();
    window.app.invalidate();
    await next();
    return { shadows, plain: window.app.drawn(), strength: window.app.sky.stats().strength };
  });
  check(drawn.shadows.shadows === drawn.strength > 0 && !drawn.plain.shadows, `${name}: shadows are ${drawn.strength > 0 ? 'drawn when asked for, and not again' : 'not drawn from this far'}`);
  check(drawn.shadows.calls <= MAX_CALLS, `${name}: ${drawn.shadows.calls} draw calls with the shadow map, ${drawn.plain.calls} without (budget ${MAX_CALLS})`);
  check(drawn.plain.triangles > 50000 && drawn.plain.triangles <= MAX_TRIANGLES, `${name}: ${drawn.plain.triangles} triangles (budget ${MAX_TRIANGLES}); ${drawn.shadows.triangles} with the shadow map`);
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
}

// Back in the inner city: idle, hover, click, colour modes.
await page.goto(`${base}/next.html${VIEWS['inner-city']}`);
await page.reload();
await settled();
await frame();
const before = await page.evaluate(() => window.app.frames());
await page.waitForTimeout(1000);
check((await page.evaluate(() => window.app.frames())) === before, 'no frame is drawn while nothing changes');

// The framing: points on the ground are where the legacy viewer's framing
// (screenPoint, tested against MapLibre in geo/view.test.js) puts them.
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
check(off < 3, `the view is framed as the legacy viewer frames it (furthest of five points ${off.toFixed(1)} px off)`);

// What is under a grid of points of the view.
const found = await page.evaluate(() => {
  const { width, height } = window.app.state.get().viewport;
  const first = {};
  for (let y = 200; y < height - 60; y += 20) {
    for (let x = 300; x < width - 40; x += 20) {
      const hit = window.app.picking.at(x, y);
      if (hit) first[hit.kind] ??= { x, y, id: hit.id };
    }
  }
  return first;
});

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
  await page.waitForSelector('#building:not([hidden])', { timeout: 10000 }).catch(() => {});
  const text = await page.evaluate(() => document.getElementById('building').innerText);
  check(/Footprint/.test(text) && /View on OpenStreetMap/.test(text), 'clicking it shows its details');
  check((await page.evaluate(() => window.app.state.get().selected?.id)) === spot.id, 'and selects it');
  if (shots) await page.screenshot({ path: path.join(shots, 'selected.png') });
  await page.click('#building .close');
  check(await page.evaluate(() => document.getElementById('building').hidden && window.app.state.get().selected === null), 'closing the panel clears the selection');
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
  const text = await page.evaluate(() => (document.getElementById('tree').hidden ? '' : document.getElementById('tree').innerText));
  check(/Municipal tree/.test(text) && /Kind/.test(text), 'clicking it shows its details');
  check(await page.evaluate(() => document.getElementById('building').hidden), 'and not a building\'s');
  const selected = await page.evaluate(() => window.app.state.get().selected);
  check(selected?.kind === 'tree' && selected.id === tree.id, 'and selects it');
  if (shots) await page.screenshot({ path: path.join(shots, 'selected-tree.png') });

  // The switch takes the trees away, from the picture and from under the pointer.
  const withTrees = await page.evaluate(() => window.app.drawn().triangles);
  await page.uncheck('#layers input');
  await frame();
  await page.evaluate(() => window.app.invalidate());
  await frame();
  const without = await page.evaluate(() => window.app.drawn().triangles);
  check(without < withTrees, `switching the trees off draws fewer triangles (${withTrees} to ${without})`);
  check((await page.evaluate(([x, y]) => window.app.picking.at(x, y)?.kind, [tree.x, tree.y])) !== 'tree', 'and no tree is found where one was');
  if (shots) await page.screenshot({ path: path.join(shots, 'trees-off.png') });
  await page.check('#layers input');
  await frame();
  await page.evaluate(() => window.app.invalidate());
  await frame();
  check((await page.evaluate(() => window.app.drawn().triangles)) === withTrees, 'switching them on brings them back');
  await page.click('#tree .close');
  check(await page.evaluate(() => document.getElementById('tree').hidden && window.app.state.get().selected === null), 'closing the panel clears the selection');
}

const modes = await page.evaluate(() => [...document.getElementById('mode').options].map((option) => option.value));
check(modes.length === 8, `the menu offers ${modes.length} colour modes`);
for (const mode of modes) {
  await page.selectOption('#mode', mode);
  await frame();
  const legendShown = await page.evaluate(() => !document.getElementById('legend').hidden);
  check(legendShown === (mode !== 'plain'), `${mode}: ${mode === 'plain' ? 'no legend' : 'legend shown'}`);
  if (shots) await page.screenshot({ path: path.join(shots, `mode-${mode}.png`) });
}

check(errors.length === 0, `no errors in the console${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
check(elsewhere.length === 0, `no requests to other servers${elsewhere.length ? `: ${elsewhere.slice(0, 3).join(' ')}` : ''}`);

await browser.close();
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
console.log('all passed');
