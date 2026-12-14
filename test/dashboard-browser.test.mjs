// Real-browser checks for the read-only history dashboard (site/). A local fixture server serves site/ with
// synthetic test-only data under /m/<mode>/data/, and headless Chromium loads it as GitHub Pages would.
// Covers every page state, URL filters and deep links, mobile master/detail, and read-only/XSS/link safety.
// Set DASHBOARD_SCREENSHOTS=<dir> to also write desktop, mobile and dark-mode screenshots to <dir>.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { safeExternalUrl } from '../site/dashboard-core.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'dashboard');
const NOW = new Date('2026-11-03T12:00:00Z');
const SHOTS = process.env.DASHBOARD_SCREENSHOTS || '';
const skip = fs.existsSync(chromium.executablePath()) ? false : 'Playwright Chromium is not installed (npx playwright install chromium)';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const MODES = new Set(['populated', 'empty', 'schema', 'badjson', 'missing', 'slow', 'warning', 'inp', 'order', 'contextual', 'events']);

// A synthetic INP run derived from a fixture run: the shared fixtures stay INP-free, so every other mode keeps proving that
// runs without an interaction scenario show no INP column or row.
const INP_RUN = '41700000200-1';
function inpRun() {
  const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'runs', '41700000001-1.json'), 'utf8'));
  const inp = [[620, 310], [580, 290], [640, 330], [600, 280], [610, 300]];
  Object.assign(detail, {
    id: INP_RUN, name: 'acrobat-plans-inp', config: 'experiments/acrobat-plans-inp.json', createdAt: '2026-11-02T20:00:00Z', detailPath: `data/runs/${INP_RUN}.json`,
    interactionsKey: 'c'.repeat(64),
    interactions: [{ action: 'waitFor', label: null }, { action: 'tap', label: 'Open the plans modal' }, { action: 'click', label: 'Pick the Pro plan' }, { action: 'auto', label: null }],
    medians: {
      before: { ...detail.medians.before, INP: 610 }, after: { ...detail.medians.after, INP: 300 }, delta: { ...detail.medians.delta, INP: -310 },
    },
    pairs: detail.pairs.map((p, i) => ({
      ...p, before: { ...p.before, INP: inp[i][0] }, after: { ...p.after, INP: inp[i][1] }, delta: { ...p.delta, INP: inp[i][1] - inp[i][0] },
    })),
  });
  return detail;
}
function inpIndex() {
  const index = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'index.json'), 'utf8'));
  const { schema, pairs, rejectedAttempts, changes, warnings, artifact, interactions, ...summary } = inpRun();
  index.runs.push(summary);
  return index;
}

function inside(base, rel) {
  const file = path.resolve(base, rel);
  return file.startsWith(base + path.sep) ? file : null;
}

function startServer() {
  const requests = [];
  let releaseSlow;
  const slowGate = new Promise((r) => { releaseSlow = r; });
  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  const sendFile = (res, file) => {
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] ?? 'application/octet-stream');
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    requests.push({ method: req.method, path: u.pathname });
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'read-only', 'text/plain');
    const m = /^\/m\/([a-z]+)\/(.*)$/.exec(decodeURIComponent(u.pathname));
    if (!m || !MODES.has(m[1]) || m[2].includes('\0')) return send(res, 404, 'not found', 'text/plain');
    const [, mode, rest] = m;
    if (!rest.startsWith('data/')) return sendFile(res, inside(SITE, rest || 'index.html'));
    const data = rest.slice('data/'.length);
    if (mode === 'empty' && data === 'index.json') return send(res, 200, JSON.stringify({ schema: 'perf-ab/history-v1', updatedAt: '2026-11-02T18:00:00Z', runs: [] }));
    if (mode === 'schema' && data === 'index.json') return send(res, 200, JSON.stringify({ schema: 'perf-ab/history-v0', runs: [] }));
    if (mode === 'badjson' && data === 'index.json') return send(res, 200, '{"schema":"perf-ab/history-v1","runs":[{"id":');
    if (mode === 'missing') return send(res, 404, 'not found', 'text/plain');
    if (mode === 'inp' && data === 'index.json') return send(res, 200, JSON.stringify(inpIndex()));
    if (mode === 'inp' && data === `runs/${INP_RUN}.json`) return send(res, 200, JSON.stringify(inpRun()));
    if (mode === 'events' && data === 'runs/41700000008-1.json') {
      const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, data), 'utf8'));
      detail.events = [{
        name: 'loaded', kind: 'mark', before: null, after: { ms: 120, n: 3 }, delta: null,
        pairs: [{ index: 2, before: null, after: { ms: 150, n: 1 }, delta: null }],
      }];
      return send(res, 200, JSON.stringify(detail));
    }
    if (mode === 'events' && data === 'runs/41700000001-1.json') {
      const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, data), 'utf8'));
      detail.events = [
        { name: 'firstContentfulPaint', kind: 'paint', before: { ms: 3730, n: 5 }, after: { ms: 3685, n: 5 }, delta: { ms: -45 } },
        { name: 'Gnav-Start', kind: 'mark', before: { ms: 912.4, n: 5 }, after: { ms: 905, n: 5 }, delta: { ms: -7.4 } },
        { name: 'merch-card:abc:duration', kind: 'measure', before: { ms: 4300, dur: 620, n: 5 }, after: { ms: 4290, dur: 590.4, n: 4 }, delta: { ms: -10, dur: -29.6 } },
        { name: 'only-after', kind: 'mark', before: null, after: { ms: 50, n: 1 }, delta: null },
      ];
      detail.events[1].pairs = [
        { index: 1, before: { ms: 888, n: 1 }, after: { ms: 222, n: 1 }, delta: { ms: -666 } },
        { index: 2, before: { ms: 950, n: 1 }, after: null, delta: null },
      ];
      detail.events[2].pairs = [
        { index: 1, before: { ms: 4000, dur: 500, n: 1 }, after: { ms: 3900, dur: 400, n: 1 }, delta: { ms: -100, dur: -100 } },
      ];
      detail.events[3].pairs = [{ index: 2, before: null, after: { ms: 50, n: 1 }, delta: null }];
      detail.preloads = {
        before: { total: 9, unused: 1 }, after: { total: 9, unused: 2 },
        rows: [
          { url: 'https://www.adobe.com/libs/blocks/video/video.js', source: 'html', type: 'Script', before: null, after: { loads: 5, unused: 5 } },
          { url: 'https://www.adobe.com/mas/libs/commerce.js', source: 'link-header', type: 'Script', before: { loads: 5, unused: 1 }, after: { loads: 5, unused: 2 } },
        ],
      };
      return send(res, 200, JSON.stringify(detail));
    }
    if (['order', 'contextual'].includes(mode) && data === 'runs/41700000001-1.json') {
      const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, data), 'utf8'));
      for (const p of detail.pairs) Object.assign(p.job, {
        order: mode === 'order' && p.index % 2 === 0 ? ['after', 'before'] : ['before', 'after'],
        orderPolicy: mode === 'order' ? 'counterbalanced' : 'baseline-first-contextual-hints',
      });
      return send(res, 200, JSON.stringify(detail));
    }
    if (mode === 'slow' && data === 'index.json') await slowGate;
    if (mode === 'warning' && data === 'runs/41700000008-1.json') {
      const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, data), 'utf8'));
      detail.warnings = [{ kind: 'environment-variability' }];
      return send(res, 200, JSON.stringify(detail));
    }
    if (mode === 'warning' && data === 'runs/41700000001-1.json') {
      const detail = JSON.parse(fs.readFileSync(path.join(FIXTURES, data), 'utf8'));
      const drift = {
        kind: 'production-source-drift', path: '/libs/utils/utils.js', repo: 'adobecom/milo', number: 7095,
        expectedMergeBaseSha256: 'a'.repeat(64), productionSha256: 'b'.repeat(64),
      };
      detail.warnings = [
        { kind: 'environment-variability', benchmark: { min: 1000, max: 1800, ratio: 1.8, threshold: 1.2 } },
        ...[1, 2, 3].map((pair) => ({ ...drift, pair })),
        { ...drift, pair: 4, productionSha256: 'c'.repeat(64) },
        { ...drift, pair: 5, path: '/libs/other.js' },
      ];
      return send(res, 200, JSON.stringify(detail));
    }
    return sendFile(res, inside(FIXTURES, data));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, releaseSlow, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

describe('history dashboard in a real browser', { skip }, () => {
  let srv;
  let browser;
  const pageErrors = [];

  before(async () => {
    srv = await startServer();
    browser = await chromium.launch();
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  });

  after(async () => {
    srv?.releaseSlow();
    await browser?.close();
    await new Promise((r) => (srv ? srv.server.close(r) : r()));
  });

  async function newPage({ mobile = false, dark = false, timezoneId = 'UTC', viewportWidth } = {}) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: viewportWidth ?? 1440, height: 900 },
      deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: dark ? 'dark' : 'light',
      reducedMotion: 'reduce',
      timezoneId,
    });
    await context.clock.setFixedTime(NOW);
    await context.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(`pageerror: ${e.message}`));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      if (/Failed to load resource: the server responded with a status of 404/.test(msg.text())) return;
      pageErrors.push(`console: ${msg.text()}`);
    });
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.origin !== srv.origin) pageErrors.push(`cross-origin request: ${req.url()}`);
      if (req.method() !== 'GET') pageErrors.push(`non-GET request: ${req.method()} ${req.url()}`);
    });
    return page;
  }

  const settled = (page) => page.waitForFunction(() => {
    const meta = document.getElementById('data-meta').textContent;
    const detail = document.getElementById('detail');
    return meta !== 'Loading history…' && !detail.hasAttribute('aria-busy');
  });

  async function open(page, mode, search = '') {
    await page.goto(`${srv.origin}/m/${mode}/${search}`);
    await settled(page);
  }

  const text = (page, sel) => page.$eval(sel, (el) => el.textContent.replace(/\s+/g, ' '));
  const verdicts = (page) => page.$$eval('#detail td.verdict[data-verdict]', (tds) => tds.map((td) => td.dataset.verdict));
  const rows = (page) => page.$$eval('#history-body a.run-link', (as) => as.map((a) => a.dataset.run));

  // Every page state must stay inert: no frames, no injected markup, only vetted links, no CSP violations.
  async function assertSafe(page) {
    const r = await page.evaluate(() => ({
      xss: window.__xss,
      csp: window.__csp,
      frames: document.querySelectorAll('iframe, frame, object, embed').length,
      imgs: [...document.images].map((i) => i.getAttribute('src')),
      scripts: [...document.scripts].map((s) => s.getAttribute('src')),
      forms: [...document.forms].map((f) => [f.getAttribute('action'), f.getAttribute('method')]),
      inputs: [...document.querySelectorAll('input[type=submit], button[type=submit], button:not([type])')].length,
      hrefs: [...document.querySelectorAll('a[href]')].map((a) => a.href),
      stray: (document.body.textContent.match(/\[object \w+\]|\bundefined\b|\bnull\b|\bNaN\b/g) ?? []),
      handlers: [...document.querySelectorAll('*')].flatMap((el) => [...el.attributes].filter((a) => /^on/i.test(a.name)).map((a) => a.name)),
      duplicateIds: [...document.querySelectorAll('[id]')].map((el) => el.id).filter((id, i, ids) => ids.indexOf(id) !== i),
    }));
    assert.equal(r.xss, undefined, 'no injected script ran');
    assert.deepEqual(r.csp, [], 'no CSP violations');
    assert.equal(r.frames, 0, 'no frames or embedded reports');
    assert.deepEqual(r.imgs, ['favicon.svg']);
    assert.deepEqual(r.scripts, ['app.js']);
    assert.deepEqual(r.forms, [[null, null]], 'the filter form has no action or method');
    assert.equal(r.inputs, 0, 'no submit controls');
    assert.deepEqual(r.handlers, [], 'no inline event handler attributes');
    assert.deepEqual(r.duplicateIds, [], 'every document id is unique');
    assert.deepEqual(r.stray, [], 'no stringified objects or missing values in the page text');
    for (const href of r.hrefs) {
      const u = new URL(href);
      assert.ok(u.origin === srv.origin ? u.pathname.startsWith('/m/') : safeExternalUrl(href) === href, `unexpected link ${href}`);
    }
  }

  test('runner details show actual counterbalanced order and contextual baseline-first exceptions', async () => {
    const page = await newPage();
    await open(page, 'order', '?run=41700000001-1');
    let detail = await text(page, '#detail');
    assert.match(detail, /order before then after/);
    assert.match(detail, /order after then before/);
    assert.doesNotMatch(detail, /fixed order: contextual hints/);
    await open(page, 'contextual', '?run=41700000001-1');
    detail = await text(page, '#detail');
    assert.match(detail, /order before then after/);
    assert.match(detail, /fixed order: contextual hints/);
    assert.doesNotMatch(detail, /order after then before/);
    await assertSafe(page);
    await page.context().close();
  });

  test('populated history: newest run selected, smoke run labelled with no performance conclusion', async () => {
    const page = await newPage();
    await open(page, 'populated');
    assert.equal((await rows(page)).length, 13);
    assert.equal(await text(page, '#history-count'), '13 total');
    assert.match(await text(page, '#data-meta'), /^13 runs · updated 2026-11-02 18:00 UTC$/);
    assert.match(await text(page, '#history-body details.skipped summary'), /^2 entries skipped: not valid history-v1 runs$/);
    assert.equal(await page.$eval('a.run-link[aria-current="true"]', (a) => a.dataset.run), '41631000001-1');
    const smokeRow = await text(page, 'tr.run-row.is-selected');
    assert.match(smokeRow, /1-pair smoke/);
    assert.equal(await page.locator('#history-body td.num').count(), 0, 'numeric metric cells stay in run details');
    const detail = await text(page, '#detail');
    assert.match(detail, /Smoke: one pair; no conclusion/);
    assert.match(detail, /1\/1 pair/);
    assert.match(detail, /US verified/);
    assert.match(detail, /acrobat-plans-latest/);
    assert.doesNotMatch(await text(page, '#detail table.medians tbody'), /Consistently|signific|confiden/i);
    assert.doesNotMatch(await text(page, '#detail .detail-head'), /signific|confiden|\bwins?\b|improve/i);
    const v = await verdicts(page);
    assert.equal(v.length, 6);
    assert.ok(v.every((x) => x === 'inconclusive'), `smoke verdicts ${v}`);
    assert.match(detail, /Direction is a descriptive heuristic, not a statistical significance test/);
    assert.match(await text(page, '#detail table.medians thead'), /Median paired Δ/);
    assert.doesNotMatch(detail, /Paired samples/);
    assert.equal(await page.locator('#detail a', { hasText: 'Download perf-ab-41631000001-1' }).getAttribute('href'),
      'https://github.com/adobecom/perf-tools/actions/runs/41631000001/artifacts/1');
    await assertSafe(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-smoke.png'), fullPage: true });
    await page.context().close();
  });

  test('timestamps and created dates follow the browser timezone', async () => {
    const page = await newPage({ timezoneId: 'America/Los_Angeles' });
    await open(page, 'populated', '?run=41631000001-1');
    assert.match(await text(page, '#data-meta'), /^13 runs · updated 2026-11-02 10:00 PST$/);
    const smokeRow = page.locator('#history-body tr.run-row').filter({ hasText: '41631000001-1' });
    assert.equal(await smokeRow.locator('time').textContent(), '2026-11-02 02:00 PST');
    assert.equal(await page.$eval('#history-body th', (el) => el.textContent), 'Created (local)');
    assert.equal(await page.$eval('#detail time[datetime]', (el) => el.textContent), '2026-11-02 02:00 PST');
    await page.fill('#filter-from', '2026-11-02');
    await page.fill('#filter-to', '2026-11-02');
    assert.deepEqual(await rows(page), ['41631000001-1']);
    await assertSafe(page);
    await page.context().close();
  });

  test('intermediate desktop keeps the wide medians table inside its local scroller', async () => {
    const page = await newPage({ viewportWidth: 1076 });
    await open(page, 'populated', '?run=41700000001-1');
    const sizes = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      table: document.querySelector('.medians').scrollWidth,
      scroller: document.querySelector('.medians-scroll').clientWidth,
      scrollable: document.querySelector('.medians-scroll').scrollWidth,
    }));
    assert.ok(sizes.table > sizes.scroller, `medians table should scroll inside wrapper: ${JSON.stringify(sizes)}`);
    assert.ok(sizes.document <= sizes.viewport, `page should not scroll horizontally: ${JSON.stringify(sizes)}`);
    await assertSafe(page);
    await page.context().close();
  });

  test('tiny unanimous changes read Within noise; a clear improvement names a direction', async () => {
    const page = await newPage();
    await open(page, 'populated', '?run=41700000002-1');
    assert.deepEqual(await verdicts(page), Array(6).fill('noise'));
    assert.doesNotMatch(await text(page, '#detail table.medians tbody'), /Consistently/);

    await open(page, 'populated', '?run=41700000001-1');
    const byMetric = await page.$$eval('#detail table.medians tbody tr', (trs) => Object.fromEntries(trs.map((tr) => [tr.querySelector('.metric-short').textContent, tr.dataset.verdict])));
    assert.deepEqual(byMetric, { Perf: 'better', FCP: 'noise', LCP: 'better', SI: byMetric.SI, TBT: 'noise', CLS: byMetric.CLS });
    const lcpRow = await text(page, '#detail table.medians tbody tr:nth-child(3)');
    assert.match(lcpRow, /Consistently better/);
    assert.match(lcpRow, /5\/5 pairs same direction/);
    assert.equal(await page.$eval('a.run-link[aria-current="true"]', (a) => a.dataset.run), '41700000001-1');
    const detail = await text(page, '#detail');
    assert.doesNotMatch(detail, /Comparable runs/);
    assert.match(detail, /57/);
    await assertSafe(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-improvement.png'), fullPage: true });
    await page.context().close();
  });

  test('timing events: marks, measures and milestones are listed and filterable', async () => {
    const page = await newPage();
    await open(page, 'events', '?run=41700000001-1');
    const rows = () => page.$$eval('#detail table.events tbody tr', (trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    assert.equal((await rows()).length, 4);
    assert.equal(await page.$eval('#sec-per-pair-numbers', (el) => el.parentElement.nextElementSibling.querySelector('h3').textContent), 'Timing events');
    assert.deepEqual(await page.locator('select[name="event-pair"] option').allTextContents(), ['All pairs · medians', 'Pair #1', 'Pair #2', 'Pair #3', 'Pair #4', 'Pair #5']);
    assert.match((await rows())[1], /^Gnav-Start Mark 912 ms 905 ms −7\.4 ms —$/);
    assert.match((await rows())[2], /^merch-card:abc:duration Measure 4,300 ms 4,290 ms −10.0 ms 620 ms → 590 ms$/);
    assert.match((await rows())[3], /only-after Mark — 50\.0 ms — —/);
    assert.match(await text(page, '#detail'), /Median per load: before 1 of 9 unused; after 2 of 9 unused\./);
    const preloads = await page.$$eval('#detail table.preloads tbody tr', (trs) => trs.map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()));
    assert.deepEqual(preloads, [
      'https://www.adobe.com/libs/blocks/video/video.js HTML — unused in 5/5 loads',
      'https://www.adobe.com/mas/libs/commerce.js Link header unused in 1/5 loads unused in 2/5 loads',
    ]);
    await page.fill('#detail input[name="event-q"]', 'gnav');
    assert.deepEqual((await rows()).map((r) => r.split(' ')[0]), ['Gnav-Start']);
    assert.match(await text(page, '#detail .event-filters'), /1 of 4 events/);
    await page.fill('#detail input[name="event-q"]', '');
    await page.selectOption('#detail select[name="event-kind"]', 'measure');
    assert.equal((await rows()).length, 1);
    await page.selectOption('#detail select[name="event-pair"]', '1');
    assert.match((await rows())[0], /4,000 ms 3,900 ms −100 ms 500 ms → 400 ms/);
    assert.match(await text(page, '.event-context'), /Pair #1/);
    assert.match(await text(page, 'table.events thead'), /AfterΔDuration/);
    await page.selectOption('#detail select[name="event-kind"]', '');
    await page.fill('#detail input[name="event-q"]', 'gnav');
    assert.deepEqual(await rows(), ['Gnav-Start Mark 888 ms 222 ms −666 ms —']);
    await page.selectOption('#detail select[name="event-pair"]', '2');
    assert.deepEqual(await rows(), ['Gnav-Start Mark 950 ms — — —']);
    await page.fill('#detail input[name="event-q"]', '');
    assert.equal((await rows()).length, 2);
    await page.selectOption('#detail select[name="event-pair"]', '3');
    assert.match((await rows())[0], /Timing data was not published for this pair/);
    await page.selectOption('#detail select[name="event-pair"]', '');
    assert.equal((await rows()).length, 4);
    assert.match(await text(page, 'table.events thead'), /Median paired Δ/);
    await page.fill('#detail input[name="event-q"]', 'nonexistent');
    assert.deepEqual(await rows(), ['No events match.']);
    await open(page, 'populated', '?run=41700000001-1');
    assert.equal(await page.locator('#detail table.events').count(), 0, 'runs without published events show no table');
    assert.equal(await page.locator('#detail table.preloads').count(), 0);
    await assertSafe(page);
    await page.context().close();
  });

  test('timing headers sort columns, retain filters and restore preferred order without reloading', async () => {
    const page = await newPage();
    await open(page, 'events', '?run=41700000001-1');
    const names = () => page.locator('.events tbody .event-name').allTextContents();
    const column = (name) => page.locator('.events thead').getByRole('button', { name, exact: true });
    const reset = page.getByRole('button', { name: 'reset sort', exact: true });
    assert.deepEqual(await names(), ['firstContentfulPaint', 'Gnav-Start', 'merch-card:abc:duration', 'only-after']);
    assert.equal(await page.locator('.events th[aria-sort="other"]').count(), 1);
    assert.equal(await reset.isVisible(), false);
    await column('After').click();
    assert.deepEqual(await names(), ['only-after', 'Gnav-Start', 'firstContentfulPaint', 'merch-card:abc:duration']);
    assert.equal(await page.locator('.events th[aria-sort="ascending"]').textContent(), 'After');
    await column('After').click();
    assert.deepEqual(await names(), ['merch-card:abc:duration', 'firstContentfulPaint', 'Gnav-Start', 'only-after']);
    assert.equal(await page.locator('.events th[aria-sort="descending"]').textContent(), 'After');
    await page.selectOption('select[name="event-pair"]', '2');
    assert.deepEqual(await names(), ['only-after', 'Gnav-Start'], 'missing after values remain last even descending');
    await page.selectOption('select[name="event-kind"]', 'mark');
    await page.fill('input[name="event-q"]', 'gnav');
    assert.deepEqual(await names(), ['Gnav-Start']);
    assert.equal(await page.locator('.events th[aria-sort="descending"]').textContent(), 'After');
    await reset.click();
    assert.equal(await page.locator('select[name="event-pair"]').inputValue(), '2');
    assert.equal(await page.locator('select[name="event-kind"]').inputValue(), 'mark');
    assert.equal(await page.locator('input[name="event-q"]').inputValue(), 'gnav');
    await page.fill('input[name="event-q"]', '');
    assert.deepEqual(await names(), ['Gnav-Start', 'only-after']);
    await page.selectOption('select[name="event-pair"]', '');
    await page.selectOption('select[name="event-kind"]', '');
    await column('Median paired Δ').click();
    assert.deepEqual(await names(), ['firstContentfulPaint', 'merch-card:abc:duration', 'Gnav-Start', 'only-after']);
    await column('Before').click();
    await column('Before').click();
    assert.deepEqual(await names(), ['merch-card:abc:duration', 'firstContentfulPaint', 'Gnav-Start', 'only-after']);
    await column('Type').click();
    assert.deepEqual(await names(), ['Gnav-Start', 'only-after', 'merch-card:abc:duration', 'firstContentfulPaint']);
    await column('Duration').click();
    assert.equal((await names())[0], 'merch-card:abc:duration');
    await column('Event').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.events th[aria-sort="ascending"]').textContent(), 'Event');
    await page.keyboard.press('Space');
    assert.deepEqual(await names(), ['only-after', 'merch-card:abc:duration', 'Gnav-Start', 'firstContentfulPaint']);
    await reset.click();
    assert.deepEqual(await names(), ['firstContentfulPaint', 'Gnav-Start', 'merch-card:abc:duration', 'only-after']);
    await assertSafe(page);
    await page.context().close();
  });

  test('INP: the column, row and scenario appear only for runs with an interaction scenario', async () => {
    const page = await newPage();
    // Runs without a scenario: no INP anywhere.
    await open(page, 'populated', '?run=41700000001-1');
    assert.doesNotMatch(await text(page, '#history-body thead'), /INP/);
    assert.deepEqual(await page.$$eval('#detail table.medians tbody .metric-short', (e) => e.map((x) => x.textContent)), ['Perf', 'FCP', 'LCP', 'SI', 'TBT', 'CLS']);
    assert.equal(await page.locator('#detail svg').count(), 0);
    assert.doesNotMatch(await text(page, '#detail'), /Interaction scenario|INP/);

    // A list containing an INP run keeps the sidebar uncluttered; the run's detail gets the INP row, pairs column and scenario.
    await open(page, 'inp', `?run=${INP_RUN}`);
    assert.doesNotMatch(await text(page, '#history-body thead'), /INP/);
    assert.equal(await page.locator('#history-body td.num').count(), 0);
    assert.deepEqual(await page.$$eval('#detail table.medians tbody .metric-short', (e) => e.map((x) => x.textContent)), ['Perf', 'FCP', 'LCP', 'SI', 'TBT', 'CLS', 'INP']);
    assert.match(await text(page, '#detail table.medians tbody tr:nth-child(7)'), /610 ms300 ms−310 ms/);
    assert.equal(await page.$eval('#detail table.medians tbody tr:nth-child(7)', (tr) => tr.dataset.verdict), 'better');
    assert.equal(await page.locator('#detail svg').count(), 0);
    assert.match(await text(page, '#detail table.pairs thead'), /INP/);
    assert.equal(await page.$$eval('#detail table.pairs thead th.num', (t) => t.length), 7);
    const scenario = await text(page, 'section[aria-labelledby="sec-interaction-scenario"]');
    assert.match(scenario, /Open the plans modal/);
    assert.match(scenario, /Pick the Pro plan/);
    assert.match(scenario, /Auto-discovered in-page interactions\s*auto/);
    assert.match(scenario, /Scenario key cccccccccccc/);
    assert.match(await text(page, '#detail'), /INP 40 ms/, 'the noise threshold is listed with the others');
    await assertSafe(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-inp.png'), fullPage: true });
    await page.context().close();
  });

  test('timing pair filters work on mobile and single-URL reports use load labels', async () => {
    const page = await newPage({ mobile: true });
    await open(page, 'events', '?run=41700000001-1');
    await page.selectOption('select[name="event-pair"]', '1');
    assert.match(await text(page, '.events tbody'), /888 ms222 ms−666 ms/);
    await page.locator('.events thead').getByRole('button', { name: 'After', exact: true }).click();
    assert.equal(await page.locator('.events th[aria-sort="ascending"]').textContent(), 'After');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await open(page, 'events', '?run=41700000008-1');
    assert.equal(await page.getByLabel('Filter timing events by load').count(), 1);
    await page.selectOption('select[name="event-pair"]', '2');
    await page.locator('.events thead').getByRole('button', { name: 'After', exact: true }).click();
    assert.equal(await text(page, '.events tbody'), 'loadedMark150 ms—');
    assert.doesNotMatch(await text(page, '.events thead'), /Before|Δ/);
    assert.match(await text(page, '.event-context'), /Load #2/);
    await assertSafe(page);
    await page.context().close();
  });

  test('worse, expired, partial, failed, non-US, single-URL and unknown runs are explicit', async () => {
    const page = await newPage();
    await open(page, 'populated', '?run=41700000003-2');
    let detail = await text(page, '#detail');
    assert.match(detail, /Consistently worse/);
    assert.match(detail, /Artifact expired/);
    assert.match(detail, /1, 2 \(failed jobs were re-run\)/);
    assert.match(detail, /attempt 2 · Chrome 142\.0\.7444\.60 · CPU benchmark \d+ · US/);
    assert.equal(await page.locator('#detail a', { hasText: /^Download/ }).count(), 0, 'no link to an expired artifact');

    await open(page, 'populated', '?run=41500000009-1');
    detail = await text(page, '#detail');
    assert.match(detail, /Artifact expired.*expired on 2026-08-31/);
    assert.equal(await page.locator('#detail a', { hasText: /^Download/ }).count(), 0);

    await open(page, 'populated', '?run=41700000005-1');
    detail = await text(page, '#detail');
    assert.match(detail, /3\/5 pairs complete; 2 excluded/);
    assert.match(detail, /2 attempts rejected/);
    assert.match(detail, /2 incomplete pairs are listed but excluded/);
    assert.equal(await page.$$eval('#detail tr.pair-incomplete.pair-start', (t) => t.length), 2);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-partial.png'), fullPage: true });

    await open(page, 'populated', '?run=41700000006-1');
    detail = await text(page, '#detail');
    assert.match(detail, /Run failed: rejected after retries/);
    assert.match(detail, /Lighthouse failed/);
    assert.match(detail, /<img src=x onerror="window\.__xss=1"> rejected after 3 attempts/, 'error text renders literally');
    assert.match(detail, /No full report artifact is available/);
    assert.match(detail, /Workflow conclusionfailure/);
    assert.equal(await page.$$eval('#detail img', (i) => i.length), 0);
    await assertSafe(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-failed.png'), fullPage: true });

    await open(page, 'populated', '?run=41700000007-1');
    detail = await text(page, '#detail');
    assert.match(detail, /Not US-verified \(DE\)/);
    assert.match(detail, /Not US verified \(DE\); region may affect results/);
    assert.match(detail, /Egress was not verified as US/);

    await open(page, 'warning', '?run=41700000008-1');
    detail = await text(page, '#detail');
    assert.match(detail, /Single URL; no before\/after comparison/);
    assert.doesNotMatch(detail, /Deltas are indicative|How direction is set/);
    assert.match(detail, /Per-load numbers/);
    assert.deepEqual(await verdicts(page), []);

    await open(page, 'populated', '?run=41700000013-1');
    assert.match(await text(page, '#detail'), /Unknown status: "queued"/);
    await page.context().close();
  });

  test('production source drift is listed in a single warnings callout', async () => {
    const page = await newPage();
    await open(page, 'warning', '?run=41700000001-1');
    const detail = await text(page, '#detail');
    assert.doesNotMatch(detail, /Runner environment varied/);
    const warnings = page.locator('#detail .callout').filter({ hasText: 'Production source drift' });
    assert.equal(await warnings.count(), 1);
    assert.match(await warnings.innerText(), /\/libs\/utils\/utils.js \(pairs 1, 2, 3, 4\)/);
    assert.match(await warnings.innerText(), /\/libs\/other.js/);
    assert.equal(await page.locator('#detail .medians tbody tr').count(), 6);
    assert.equal(await page.locator('#detail .pairs tr.pair-start').count(), 5);
    assert.equal(await page.locator('#detail svg').count(), 0);
    assert.equal(await warnings.locator('a').first().textContent(), 'adobecom/milo#7095');
    await assertSafe(page);
    await page.context().close();
  });

  test('missing or malformed detail files and unknown deep links fail visibly', async () => {
    const page = await newPage();
    await open(page, 'populated', '?run=41700000011-1');
    let detail = await text(page, '#detail');
    assert.match(detail, /Run detail could not be loaded/);
    assert.match(detail, /HTTP 404/);
    assert.equal(await text(page, '#detail h2'), 'www.adobe.com/express/%3Cscript%3Ewindow.__xss=1%3C/script%3E', 'URL renders as text');
    assert.equal(await page.$$eval('#detail script, #history-body script', (s) => s.length), 0);
    await assertSafe(page);

    await open(page, 'populated', '?run=41700000012-1');
    detail = await text(page, '#detail');
    assert.match(detail, /Run detail has an unexpected format/);
    assert.match(detail, /attempt 1 \(no link published\)/);
    assert.equal(await page.locator('#detail a[href^="javascript"]').count(), 0);
    await assertSafe(page);

    await open(page, 'populated', '?run=99999999999-1');
    assert.match(await text(page, '#detail'), /Run 99999999999-1 is not in the published history/);
    await page.context().close();
  });

  test('filters live in the URL; no-match and hidden-selection states are explicit', async () => {
    const page = await newPage();
    await open(page, 'populated', '?q=acrobat');
    assert.equal(await page.inputValue('#filter-q'), 'acrobat');
    assert.equal(await text(page, '#history-count'), '1 of 13 shown');
    assert.deepEqual(await rows(page), ['41631000001-1']);

    await open(page, 'populated', '?status=failed');
    assert.deepEqual(await rows(page), ['41700000006-1', '41700000007-1']);

    await open(page, 'populated', '?status=failed&run=41700000001-1');
    assert.match(await text(page, '#detail'), /This run is hidden by the current filters\./);

    await open(page, 'populated', '?q=no-such-page');
    assert.match(await text(page, '#history-body'), /No runs match these filters13 published runs are hidden/);
    await page.click('#history-body button:has-text("Clear filters")');
    assert.equal((await rows(page)).length, 13);
    assert.equal(new URL(page.url()).search, '');
    assert.equal(await page.isDisabled('#filter-clear'), true);

    await page.selectOption('#filter-status', 'partial');
    assert.deepEqual(await rows(page), ['41700000005-1']);
    assert.equal(new URL(page.url()).searchParams.get('status'), 'partial');
    await page.fill('#filter-from', '2026-10-31');
    await page.selectOption('#filter-status', '');
    await page.waitForFunction(() => document.querySelectorAll('#history-body a.run-link').length === 2);
    assert.deepEqual(await rows(page), ['41631000001-1', '41700000006-1']);

    const oldKey = await page.$eval('#filter-profile', (s) => [...s.options].find((o) => /13\.5\.0/.test(o.textContent))?.value);
    await page.click('#filter-clear');
    await page.selectOption('#filter-profile', oldKey);
    assert.deepEqual(await rows(page), ['41400000010-1']);

    await page.click('#filter-clear');
    await page.click('a.run-link[data-run="41700000005-1"]');
    await settled(page);
    assert.equal(new URL(page.url()).searchParams.get('run'), '41700000005-1');
    await page.click('a.run-link[data-run="41700000001-1"]');
    await settled(page);
    await page.goBack();
    await settled(page);
    assert.equal(await page.$eval('a.run-link[aria-current="true"]', (a) => a.dataset.run), '41700000005-1');
    assert.match(await text(page, '#detail'), /3\/5 pairs complete/);
    await assertSafe(page);
    await page.context().close();
  });

  test('loading, empty, unpublished, wrong-schema and invalid-JSON histories', async () => {
    const page = await newPage();
    await page.goto(`${srv.origin}/m/slow/`);
    await page.waitForSelector('#history-body[aria-busy="true"]');
    assert.equal(await text(page, '#data-meta'), 'Loading history…');
    assert.equal(await page.$eval('#detail', (d) => d.getAttribute('aria-busy')), 'true');
    srv.releaseSlow();
    await settled(page);
    assert.equal((await rows(page)).length, 13);

    await open(page, 'empty');
    assert.equal(await text(page, '#history-body'), '');
    assert.equal(await page.locator('#history-body .empty').count(), 0);
    assert.match(await text(page, '#data-meta'), /^0 runs · updated/);
    assert.match(await text(page, '#detail'), /Nothing to show yet/);
    assert.equal(await page.locator('.topbar-nav a').getAttribute('href'),
      'https://github.com/adobecom/perf-tools/actions/workflows/perf-ab.yml');
    await assertSafe(page);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-empty.png') });

    await open(page, 'missing');
    assert.match(await text(page, '#history-body'), /History is not published yet.*HTTP 404/);
    assert.equal(await text(page, '#data-meta'), 'History unavailable');
    assert.equal(await page.locator('#history-body button', { hasText: 'Retry' }).count(), 1);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'desktop-not-published.png') });

    await open(page, 'schema');
    assert.match(await text(page, '#history-body'), /History has an unexpected format.*history-v0/);

    await open(page, 'badjson');
    assert.match(await text(page, '#history-body'), /History could not be loaded.*not valid JSON/);
    await page.click('#history-body button:has-text("Retry")');
    await settled(page);
    assert.match(await text(page, '#history-body'), /not valid JSON/);
    await assertSafe(page);
    await page.context().close();
  });

  test('mobile: list first, run detail on selection, back returns to the list', async () => {
    const page = await newPage({ mobile: true });
    await open(page, 'populated');
    assert.equal(await page.$eval('#layout', (l) => l.dataset.view), 'list');
    assert.equal(await page.isVisible('#detail'), false);
    assert.equal(await page.$$eval('a.run-link[aria-current="true"]', (a) => a.length), 0, 'nothing auto-selected on narrow screens');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `page scrolls horizontally by ${overflow}px`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'mobile-list.png'), fullPage: true });

    await page.click('a.run-link[data-run="41631000001-1"]');
    await settled(page);
    assert.equal(await page.$eval('#layout', (l) => l.dataset.view), 'detail');
    assert.equal(await page.isVisible('.history'), false);
    assert.equal(await page.isVisible('#detail .back'), true);
    assert.match(await text(page, '#detail'), /Smoke: one pair; no conclusion/);
    const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(detailOverflow <= 0, `detail scrolls horizontally by ${detailOverflow}px`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'mobile-smoke-detail.png'), fullPage: true });

    await page.click('#detail .back');
    assert.equal(await page.$eval('#layout', (l) => l.dataset.view), 'list');
    assert.equal(new URL(page.url()).searchParams.get('run'), null);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.run), '41631000001-1');

    await open(page, 'populated', '?run=41700000001-1');
    assert.equal(await page.$eval('#layout', (l) => l.dataset.view), 'detail');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'mobile-improvement-detail.png'), fullPage: true });
    await assertSafe(page);
    await page.context().close();
  });

  test('dark mode renders the same detail', { skip: !SHOTS && 'screenshots only (DASHBOARD_SCREENSHOTS)' }, async () => {
    const page = await newPage({ dark: true });
    await open(page, 'populated', '?run=41700000001-1');
    await assertSafe(page);
    await page.screenshot({ path: path.join(SHOTS, 'desktop-improvement-dark.png'), fullPage: true });
    await page.context().close();
  });

  test('uploading and dragging-and-dropping a Splunk CSV renders charts and analysis locally', async () => {
    const page = await newPage();
    await open(page, 'populated');

    // 0. Click Splunk Analyzer button -> opens Splunk page links & custom query builder.
    await page.click('#splunk-upload-btn');
    await page.waitForSelector('#detail h2:has-text("Splunk pageperf Explorer")');
    assert.ok(await page.locator('#detail table tbody tr').count() >= 10);
    assert.match(await text(page, '#detail table tbody tr:has-text("www.adobe.com/pricing.html")'), /Pricing.*20%/);
    assert.match(await text(page, '#detail table tbody tr:has-text("Creative Cloud Plans")'), /20%/);
    assert.match(await text(page, '#detail table tbody tr:has-text("Creative Cloud Pro Plans")'), /creativecloud\/pro\/plans\.html.*20%/);
    assert.match(await text(page, '#detail table tbody tr:has-text("Acrobat Plans")'), /20%/);
    assert.match(await text(page, '#detail table tbody tr:has-text("Products Catalog")'), /30%/);
    const acrobat1hHref = await page.locator('#detail table tbody tr', { hasText: 'Acrobat Plans' }).locator('a', { hasText: '1 hour' }).getAttribute('href');
    assert.match(acrobat1hHref, /^https:\/\/splunk-us\.corp\.adobe\.com\/.*earliest=-60m%40m.*acrobat%2Fplans\.html/);
    await page.fill('#detail input[aria-label="Custom Adobe page URL for Splunk query"]', 'www.adobe.com/products/illustrator.html');
    await page.check('#detail input[type="checkbox"]');
    const custom7dHref = await page.locator('.splunk-custom-row a', { hasText: '7 days' }).getAttribute('href');
    assert.match(custom7dHref, /earliest=-7d%40h.*illustrator\.html/);
    await assertSafe(page);

    // 1. Upload a raw Splunk CSV via the file picker input.
    const rawLine1 = JSON.stringify({
      log_timestamp: '2026-11-19T13:22:45.131Z',
      log_message: 'client=pageperf¦type=e¦sample=100¦user-agent=Mozilla/5.0 Chrome/126.0.0.0¦referer=https://www.adobe.com/acrobat/plans.html¦message=cls=0.002,country=us,downlink=10,lcp=900,lcpEl=&lt;h1&gt;Hero&lt;/h1&gt;,lcpElType=h1,lcpSectionOne=true,loggedIn=false,manifest1path=/acrobat/a.json,manifest1selected=all,os=win,url=www.adobe.com/acrobat/plans.html,windowHeight=800,windowWidth=1280',
    });
    const rawLine2 = JSON.stringify({
      log_timestamp: '2026-11-19T13:35:00.000Z',
      log_message: 'client=pageperf¦type=e¦sample=100¦user-agent=Mozilla/5.0 Tokowaka/1.0¦referer=https://www.adobe.com/acrobat/plans.html¦message=cls=0.45,country=de,downlink=0.4,lcp=4500,lcpElType=Element Was Replaced,lcpSectionOne=false,loggedIn=false,os=mac,url=www.adobe.com/acrobat/plans.html,windowHeight=800,windowWidth=390',
    });
    const rawCsv = `"_time","_raw"\n"2026-11-19T13:22:45.131+0000","${rawLine1.replace(/"/g, '""')}"\n"2026-11-19T13:35:00.000+0000","${rawLine2.replace(/"/g, '""')}"\n`;

    await page.setInputFiles('#splunk-file', { name: 'acrobat-raw.csv', mimeType: 'text/csv', buffer: Buffer.from(rawCsv) });
    await page.waitForSelector('#detail h2:has-text("www.adobe.com/acrobat/plans.html")');
    assert.equal(await page.locator('#splunk-list .splunk-item').count(), 1);
    // Human-only filter is enabled by default (1 of 2 shown, 900 ms).
    assert.equal(await page.isChecked('.splunk-check input[type="checkbox"]'), true);
    assert.match(await text(page, '#detail .splunk-filters'), /1 of 2 shown/);
    assert.match(await text(page, '#detail .splunk-kpis'), /900 ms/);
    assert.match(await text(page, '#detail'), /P75 LCP.*Local browser analysis/);
    assert.match(await text(page, '#detail'), /pageperf-rate.*Chrome \+ consented only/);

    // Uncheck "Human-only traffic" to include synthetic events and inspect the slow dot.
    await page.uncheck('.splunk-check input[type="checkbox"]');
    assert.match(await text(page, '#detail .splunk-filters'), /2 of 2 shown/);
    assert.equal(await page.locator('#detail svg').count(), 6);
    assert.equal(await page.locator('#detail svg[aria-label="LCP P75 and P50 trend line chart"] polyline').count(), 2);
    assert.equal(await page.getAttribute('.chart-toolbar button:has-text("0–10 s")', 'aria-selected'), 'true');
    const scatter = page.locator('svg[aria-label="LCP over time scatter plot"]');
    assert.ok((await scatter.locator('.chart-label').allTextContents()).includes('10s'));
    for (const [deltaMode, deltaY, maxRatio] of [[0, -4, 1.01], [1, -1, 1.025], [2, -1, 1.115], [0, -1000, 1.115]]) {
      const ratio = await scatter.evaluate(async (svg, wheel) => {
        const distance = () => Math.abs(
          Number(svg.querySelector('.chart-ref[data-zone="good"]').getAttribute('y1'))
          - Number(svg.querySelector('.chart-ref[data-zone="poor"]').getAttribute('y1')),
        );
        const before = distance();
        const rect = svg.getBoundingClientRect();
        svg.dispatchEvent(new WheelEvent('wheel', { ...wheel, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, cancelable: true }));
        await new Promise(requestAnimationFrame);
        return distance() / before;
      }, { deltaMode, deltaY });
      assert.ok(ratio > 1 && ratio < maxRatio, `Wheel mode ${deltaMode}: ${ratio}`);
      await page.click('.chart-tool-btn:has-text("Reset")');
    }
    const trendDot = page.locator('.trend-dot').first();
    await trendDot.hover();
    const trendPreview = page.locator('section[aria-labelledby="sec-lcp-trend"] .chart-hover-strip');
    assert.match(await trendPreview.textContent(), /Nov 19, 2026/);
    assert.match(await trendDot.getAttribute('aria-label'), /Nov 19, 2026/);
    await trendDot.focus();
    assert.match(await trendPreview.textContent(), /Nov 19, 2026/);
    assert.match(await text(page, '#detail .splunk-kpis'), /50% \/ 50%/);
    await page.click('.device-radio-btn:has-text("Mobile")');
    assert.equal(await page.getAttribute('.device-radio-btn:has-text("Mobile")', 'aria-checked'), 'true');
    assert.match(await text(page, '#detail .splunk-filters'), /1 of 2 shown/);
    await page.click('.device-radio-btn:has-text("All")');
    assert.match(await text(page, '#detail'), /1 synthetic\/automation event included/);

    // Click the slow timeline dot and verify the event inspector shows root-cause details.
    assert.equal(await page.isVisible('.event-inspector'), false);
    await page.click('.chart-dot[data-zone="poor"]');
    assert.equal(await page.isVisible('.event-inspector'), true);
    assert.match(await text(page, '.event-inspector'), /LCP 4\.50 s/);
    assert.match(await text(page, '.event-inspector'), /Slow connection \(downlink 0\.4 Mbps\)/);
    assert.match(await text(page, '.event-inspector'), /Tokowaka/);
    await page.click('.event-inspector button:has-text("Clear selection")');
    assert.equal(await page.isVisible('.event-inspector'), false);
    assert.match(await text(page, 'section[aria-labelledby="sec-lcp-timeline"] .chart-hover-strip'), /Hover a dot to preview/);

    // Re-enable Human-only traffic via the diagnostic callout button and test MEP filter.
    await page.click('#detail button:has-text("Show human-only traffic")');
    assert.equal(await page.isChecked('.splunk-check input[type="checkbox"]'), true);
    assert.match(await text(page, '#detail .splunk-filters'), /1 of 2 shown/);
    await page.click('.splunk-tabs button:has-text("MEP Manifests")');
    assert.match(await text(page, '#detail'), /\/acrobat\/a\.json \(all\)/);
    // Filter by "No MEP manifest" and verify the <select> persists its chosen value across re-render.
    await page.uncheck('.splunk-check input[type="checkbox"]');
    await page.selectOption('select[aria-label="Filter by MEP manifest"]', 'none');
    assert.equal(await page.inputValue('select[aria-label="Filter by MEP manifest"]'), 'none');
    assert.match(await text(page, '#detail .splunk-filters'), /1 of 2 shown/);
    await page.selectOption('select[aria-label="Filter by MEP manifest"]', '');
    assert.equal(await page.inputValue('select[aria-label="Filter by MEP manifest"]'), '');
    await assertSafe(page);

    // Verify timeline zoom presets, zoom in/out, and reset on extreme outliers.
    const outlierLine = JSON.stringify({
      log_timestamp: '2026-11-19T13:50:00.000Z',
      log_message: 'client=pageperf¦type=e¦sample=100¦user-agent=Mozilla/5.0 Chrome/126.0.0.0¦referer=https://www.adobe.com/acrobat/plans.html¦message=cls=0,country=us,downlink=10,lcp=3638020,lcpEl=&lt;h1&gt;Hero&lt;/h1&gt;,lcpElType=h1,lcpSectionOne=true,loggedIn=false,os=win,url=www.adobe.com/acrobat/plans.html,windowHeight=800,windowWidth=1280',
    });
    const outlierCsv = `${rawCsv}"2026-11-19T13:50:00.000+0000","${outlierLine.replace(/"/g, '""')}"\n`;
    await page.setInputFiles('#splunk-file', { name: 'acrobat-outlier.csv', mimeType: 'text/csv', buffer: Buffer.from(outlierCsv) });
    await page.waitForSelector('.chart-clipped-badge');
    assert.match(await text(page, '.chart-clipped-badge'), /1 outlier > 10s hidden/);
    await page.click('.chart-clipped-badge');
    assert.equal(await page.isVisible('.chart-clipped-badge'), false);
    await page.click('.chart-tool-btn:has-text("+")');
    assert.equal(await page.isDisabled('.chart-tool-btn:has-text("Reset")'), false);
    await page.click('.chart-tool-btn:has-text("Reset")');
    await page.waitForSelector('.chart-clipped-badge');
    assert.equal(await page.getAttribute('.chart-toolbar button:has-text("0–10 s")', 'aria-selected'), 'true');
    // Verify extreme LCP background-tab insight & expandable slowest-events detail row.
    assert.match(await text(page, '#detail'), /extreme LCP outlier.*firstHiddenTime/i);
    await page.locator('.slow-row').first().click();
    await page.waitForSelector('.slow-detail-row');
    assert.match(await text(page, '.slow-detail-row'), /background-opened tab/i);
    // Verify breakdown column sorting works without errors.
    await page.click('section[aria-labelledby="sec-breakdowns"] button.breakdown-sort:has-text("P75 LCP")');
    assert.equal(await page.locator('section[aria-labelledby="sec-breakdowns"] th[aria-sort="descending"]').count(), 1);
    await assertSafe(page);

    // 2. Drag and drop a non-CSV file directly onto the page -> smooth rejection.
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(['{"hello":1}'], 'not-splunk.json', { type: 'application/json' }));
      document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }));
      document.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
    });
    await page.waitForSelector('#detail .callout[data-tone="bad"]');
    assert.match(await text(page, '#detail'), /Could not open not-splunk\.json.*not a CSV file/);
    assert.equal(await page.isVisible('#drop-overlay'), false);

    // 3. Drag and drop a Splunk stats CSV directly onto the page -> renders stats chart & table.
    const statsCsv = 'pp_lcpEl,lcpCount,percent,p50_lcp,p75_lcp,p95_lcp\n<h1>Hero</h1>,80,80,1000,1500,2800\n<p>Body</p>,20,20,2100,3400,7200\n';
    await page.evaluate((csvText) => {
      const dt = new DataTransfer();
      dt.items.add(new File([csvText], 'splunk-stats.csv', { type: 'text/csv' }));
      document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: dt }));
      document.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
    }, statsCsv);
    await page.waitForSelector('#detail h2:has-text("splunk-stats.csv")');
    assert.equal(await page.locator('#splunk-list .splunk-item').count(), 3);
    assert.match(await text(page, '#detail'), /Aggregated stats CSV/);
    assert.match(await text(page, '#detail'), /LCP element distribution/);
    await assertSafe(page);

    // Clicking a perf-ab run switches smoothly back.
    await page.click('a.run-link[data-run="41700000001-1"]');
    await settled(page);
    assert.equal(await text(page, '#detail h2'), 'www.adobe.com/products/photoshop.html');
    await page.context().close();
  });

  test('the dashboard only ever issued GET requests for its own files', () => {
    assert.deepEqual(pageErrors, []);
    assert.ok(srv.requests.length > 20);
    for (const r of srv.requests) {
      assert.equal(r.method, 'GET', `${r.method} ${r.path}`);
      assert.match(r.path, /^\/m\/[a-z]+\/(|index\.html|app\.js|dashboard-core\.mjs|splunk-core\.mjs|styles\.css|favicon\.svg|data\/index\.json|data\/runs\/[0-9]+-[0-9]+\.json)$/, r.path);
    }
  });
});
