// A smoke test of the three.js viewer in a real browser: it opens /next.html,
// waits for the tiles of a few views, and checks that buildings are drawn,
// hovered, clicked and recoloured, that nothing is drawn while nothing changes,
// that the console stays clean and that no request leaves the server.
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
      return !app.terrain.count().loading && !coarse.loading && !detail.loading && drawn.coarse === coarse.loaded && drawn.detail === detail.loaded;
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
  const { calls, triangles } = await page.evaluate(() => window.app.drawn());
  const tiles = await page.evaluate(() => window.app.city.count());
  check(triangles > 50000, `${name}: buildings are drawn (${triangles} triangles in ${calls} draw calls; ${tiles.coarse} coarse and ${tiles.detail} detail tiles)`);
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

// A building near the middle of the view: look for one around the centre.
const spot = await page.evaluate(() => {
  const { width, height } = window.app.state.get().viewport;
  for (let dy = 0; dy < 300; dy += 20) {
    for (const dx of [0, 40, -40, 80, -80]) {
      const hit = window.app.picking.at(width / 2 + dx, height / 2 + dy);
      if (hit) return { x: width / 2 + dx, y: height / 2 + dy, id: hit.id };
    }
  }
  return null;
});
check(spot !== null, 'a building is found under a point of the view');
if (spot) {
  await page.mouse.move(spot.x, spot.y);
  await frame();
  check((await page.evaluate(() => window.app.state.get().hover)) === spot.id, 'the building under the pointer is the hovered one');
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
