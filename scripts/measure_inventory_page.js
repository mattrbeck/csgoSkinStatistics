// Measures what the inventory page costs to load, filter, sort and scroll, for whatever inventory
// the fixture server on :5199 is serving. For a big one:
//
//   python3 scripts/make_fixtures.py --large 2000 --out /tmp/fixtures-2000
//   dotnet run --no-launch-profile -c Release -- --Fixtures:Directory=/tmp/fixtures-2000 \
//       --SteamEgress:MinIntervalSeconds=0 --urls=http://127.0.0.1:5199
//   node scripts/measure_inventory_page.js [cpuSlowdown] [phone]
//
// e.g. `node scripts/measure_inventory_page.js 4 phone` for a 375x812 screen on a CPU four times
// slower. Prints one JSON object. Headless Chromium, with every image answered by a 1x1 pixel: the
// numbers are script, style and layout - not image decoding or painting, which a real device adds.
// Use it to compare two versions of the page on the same machine, not as a forecast for a phone.
const { chromium } = require('@playwright/test');

const BASE = 'http://127.0.0.1:5199';
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64');
const throttle = Number(process.argv[2] || 1);
const viewport = process.argv[3] === 'phone' ? { width: 375, height: 812 } : { width: 1440, height: 900 };

const metricsOf = async cdp => Object.fromEntries(
  (await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
const delta = (a, b, k) => Math.round((b[k] - a[k]) * 1000);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport });
  await page.route(url => !url.href.startsWith(BASE), route =>
    route.request().resourceType() === 'image'
      ? route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL })
      : route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });

  // Warm the server's inventory cache so the load below times the page, not the first build.
  await page.request.get(BASE + '/api/inventory?steamid=fixture');

  const before = await metricsOf(cdp);
  const t0 = Date.now();
  await page.goto(BASE + '/?q=fixture');
  await page.locator('#inventory-grid inventory-item').first().waitFor();
  await page.waitForFunction(() => getComputedStyle(document.getElementById('inventory-status')).display === 'none');
  // Two frames, so the first paint with every card in place is in the numbers.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const loaded = await metricsOf(cdp);
  const wall = Date.now() - t0;

  const dom = await page.evaluate(() => {
    const count = root => {
      let n = 0;
      for (const el of root.querySelectorAll('*')) { n += 1; if (el.shadowRoot) n += count(el.shadowRoot); }
      return n;
    };
    const cards = document.querySelectorAll('#inventory-grid inventory-item');
    return {
      cards: cards.length,
      nodes: count(document),
      pageHeight: document.documentElement.scrollHeight,
      images: [...cards].reduce((n, c) => n + c.shadowRoot.querySelectorAll('img').length, 0),
    };
  });
  const payload = await page.evaluate(async () => {
    const entry = performance.getEntriesByType('resource').find(e => e.name.includes('/api/inventory'));
    return entry ? { transfer: entry.transferSize, decoded: entry.decodedBodySize } : null;
  });

  // A filter change: toggle one rarity tier on and off, timing each to the next frame.
  const filter = async () => page.evaluate(async () => {
    const button = document.querySelector('.rarity-legend-item');
    const t = performance.now();
    button.click();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round(performance.now() - t);
  });
  const beforeFilter = await metricsOf(cdp);
  const filterOn = await filter();
  await page.waitForTimeout(400);
  const filterOff = await filter();
  await page.waitForTimeout(400);
  const afterFilter = await metricsOf(cdp);

  // A sort change re-orders every card.
  const beforeSort = await metricsOf(cdp);
  const sort = await page.evaluate(async () => {
    const select = document.getElementById('sort-select');
    const t = performance.now();
    select.value = 'float';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return Math.round(performance.now() - t);
  });
  await page.waitForTimeout(400);
  const afterSort = await metricsOf(cdp);

  // Scrolling: the whole page in steps of one screen, recording each frame's length.
  const scroll = await page.evaluate(async () => {
    const frames = [];
    const step = innerHeight;
    const end = document.documentElement.scrollHeight - innerHeight;
    let last = performance.now();
    for (let y = 0; y < Math.min(end, step * 60); y += step) {
      scrollTo(0, y);
      await new Promise(r => requestAnimationFrame(r));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    frames.sort((a, b) => a - b);
    return {
      screens: frames.length,
      median: Math.round(frames[Math.floor(frames.length / 2)] * 10) / 10,
      p95: Math.round(frames[Math.floor(frames.length * 0.95)] * 10) / 10,
      worst: Math.round(frames[frames.length - 1] * 10) / 10,
    };
  });

  console.log(JSON.stringify({
    throttle, viewport: `${viewport.width}x${viewport.height}`,
    ...dom,
    heapMB: Math.round(loaded.JSHeapUsedSize / 1048576 * 10) / 10,
    payload,
    load: {
      wallMs: wall,
      scriptMs: delta(before, loaded, 'ScriptDuration'),
      styleMs: delta(before, loaded, 'RecalcStyleDuration'),
      layoutMs: delta(before, loaded, 'LayoutDuration'),
      taskMs: delta(before, loaded, 'TaskDuration'),
    },
    filterToggle: { onMs: filterOn, offMs: filterOff,
      styleMs: delta(beforeFilter, afterFilter, 'RecalcStyleDuration'),
      layoutMs: delta(beforeFilter, afterFilter, 'LayoutDuration') },
    sort: { ms: sort, styleMs: delta(beforeSort, afterSort, 'RecalcStyleDuration'),
      layoutMs: delta(beforeSort, afterSort, 'LayoutDuration') },
    scroll,
  }, null, 1));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
