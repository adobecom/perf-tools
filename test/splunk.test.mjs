// Unit tests for client-side Splunk CSV parsing and analysis (site/splunk-core.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as splunk from '../site/splunk-core.mjs';

test('isCsvFile accepts CSV extensions and CSV MIME types, rejects non-CSV files', () => {
  assert.equal(splunk.isCsvFile({ name: 'export.csv', type: '' }), true);
  assert.equal(splunk.isCsvFile({ name: 'EXPORT.CSV', type: 'application/vnd.ms-excel' }), true);
  assert.equal(splunk.isCsvFile({ name: 'splunk-data', type: 'text/csv; charset=utf-8' }), true);
  assert.equal(splunk.isCsvFile({ name: 'report.json', type: 'application/json' }), false);
  assert.equal(splunk.isCsvFile({ name: 'image.png', type: 'image/png' }), false);
  assert.equal(splunk.isCsvFile({ name: 'notes.txt', type: 'text/plain' }), false);
  assert.equal(splunk.isCsvFile(null), false);
});

test('parseCsv handles BOM, CRLF, quoted commas and escaped quotes, and rejects invalid inputs', () => {
  const parsed = splunk.parseCsv('\uFEFF"a","b"\r\n"hello, ""world""","123"\r\n');
  assert.deepEqual(parsed.headers, ['a', 'b']);
  assert.deepEqual(parsed.rows, [['hello, "world"', '123']]);

  assert.throws(() => splunk.parseCsv('a\0b'), splunk.SplunkError);
  assert.throws(() => splunk.parseCsv('"unclosed'), splunk.SplunkError);
  assert.throws(() => splunk.parseCsv('only_header\n'), splunk.SplunkError);
});

test('parseSplunkCsv parses raw _time/_raw Splunk exports including commas in manifests and bots', () => {
  const row1 = JSON.stringify({
    log_timestamp: '2026-11-19T13:22:45.131Z',
    log_message: 'client=pageperf¦type=e¦sample=100¦user-agent=Mozilla/5.0 Chrome/126.0.0.0¦referer=https://www.adobe.com/acrobat/plans.html?a=1&amp;b=2¦message=chromeVer=126.0.0.0,cls=0.002,country=il,downlink=0.4,isFrag=false,isMep=true,lcp=4104,lcpEl=&lt;h1 id="title"&gt;Plans&lt;/h1&gt;,lcpElType=h1,lcpSectionOne=true,loggedIn=false,manifest1path=/acrobat/swap.json,manifest1selected=countryip(it,pt,es),os=win,tablet=no,url=www.adobe.com/acrobat/plans.html,windowHeight=800,windowWidth=1200',
  });
  const row2 = JSON.stringify({
    log_timestamp: '2026-11-19T13:31:51.400Z',
    log_message: 'client=pageperf¦type=e¦sample=100¦user-agent=Mozilla/5.0 Tokowaka/1.0 AdobeEdgeOptimize/1.0¦referer=https://www.adobe.com/acrobat/plans.html¦message=cls=0.527,country=cn,downlink=10,lcp=697,lcpElType=Element Was Replaced,lcpSectionOne=true,os=mac,url=www.adobe.com/acrobat/plans.html,windowHeight=1080,windowWidth=1920',
  });
  const csv = '"_time","_raw"\n'
    + `"2026-11-19T13:22:45.131+0000","${row1.replace(/"/g, '""')}"\n`
    + `"2026-11-19T13:31:51.400+0000","${row2.replace(/"/g, '""')}"\n`;

  const parsed = splunk.parseSplunkCsv(csv, 'raw.csv');
  assert.equal(parsed.kind, 'events');
  assert.equal(parsed.source, 'raw');
  assert.equal(parsed.events.length, 2);

  assert.equal(parsed.events[0].lcp, 4104);
  assert.equal(parsed.events[0].lcpEl, '<h1 id="title">Plans</h1>');
  assert.equal(parsed.events[0].manifests[0].selected, 'countryip(it,pt,es)');
  assert.equal(parsed.events[0].bot, null);

  assert.equal(parsed.events[1].lcpEl, '(Element Was Replaced / Missing)');
  assert.equal(parsed.events[1].bot, 'Tokowaka');

  const humanOnly = splunk.analyzeSplunk(parsed);
  assert.equal(humanOnly.botCount, 1);
  assert.equal(humanOnly.matchedEvents, 1);
  assert.equal(humanOnly.cls.max, 0.002);

  const withBots = splunk.analyzeSplunk(parsed, { ...splunk.EMPTY_SPLUNK_FILTERS, excludeBots: false });
  assert.equal(withBots.matchedEvents, 2);
  assert.equal(withBots.cls.max, 0.527);
  assert.ok(withBots.insights.some((i) => /synthetic\/automation/i.test(i.title)));
});

test('parseSplunkCsv parses extracted pp_* columns and aggregated stats tables', () => {
  const extractedCsv = [
    '_time,pp_lcp,pp_cls,pp_lcpEl,pp_windowWidth,pp_country,pp_url',
    '2026-11-19T10:00:00Z,1200,0.01,<h1>Hero</h1>,1280,us,www.adobe.com/test.html',
    '2026-11-19T10:05:00Z,3200,0.02,<h1>Hero</h1>,390,gb,www.adobe.com/test.html',
  ].join('\n');
  const extracted = splunk.parseSplunkCsv(extractedCsv, 'fields.csv');
  assert.equal(extracted.kind, 'events');
  assert.equal(extracted.source, 'fields');
  const analysis = splunk.analyzeSplunk(extracted);
  assert.equal(analysis.matchedEvents, 2);
  assert.equal(analysis.breakdowns.device.length, 2);

  const statsCsv = [
    'device,pp_lcpEl,lcpCount,percent,p50_lcp,p75_lcp,p95_lcp',
    'desktop,<h1>Plans</h1>,90,90.0,750,1200,2600',
    'mobile,<p>Subhead</p>,10,10.0,2200,3500,9000',
  ].join('\n');
  const stats = splunk.parseSplunkCsv(statsCsv, 'stats.csv');
  assert.equal(stats.kind, 'stats');
  assert.equal(stats.hasDevice, true);
  assert.equal(stats.totalCount, 100);
  const statsAnalysis = splunk.analyzeSplunk(stats);
  assert.equal(statsAnalysis.rows[0].cwvStatus, 'good');
  assert.equal(statsAnalysis.rows[1].cwvStatus, 'ni');
});

test('parseSplunkCsv rejects unrecognized CSV schemas clearly', () => {
  assert.throws(() => splunk.parseSplunkCsv('foo,bar\n1,2\n', 'other.csv'), /Unrecognized Splunk CSV columns/);
});

test('buildSplunkUrl builds valid Splunk search URLs for time ranges and locale toggles', () => {
  const url = splunk.buildSplunkUrl('https://www.adobe.com/acrobat/plans.html?foo=1', splunk.SPLUNK_TIME_RANGES[0]);
  const u = new URL(url);
  assert.equal(u.origin, 'https://splunk-us.corp.adobe.com');
  assert.equal(u.searchParams.get('earliest'), '-60m@m');
  assert.equal(u.searchParams.get('latest'), 'now');
  assert.match(u.searchParams.get('q'), /"client=pageperf" "url=www\.adobe\.com\/acrobat\/plans\.html"/);
  assert.match(u.searchParams.get('q'), /\| table _time, _raw$/);

  const allLocalesUrl = new URL(splunk.buildSplunkUrl('www.adobe.com/products/photoshop.html', splunk.SPLUNK_TIME_RANGES[3], { allLocales: true }));
  assert.equal(allLocalesUrl.searchParams.get('earliest'), '-7d@h');
  assert.match(allLocalesUrl.searchParams.get('q'), /"url=www\.adobe\.com\/\*\/products\/photoshop\.html"/);
});

test('buildTrendBuckets aggregates timeline points into ordered P50/P75/P95 buckets', () => {
  const t0 = Date.parse('2026-11-19T12:00:00Z');
  const pts = [
    { timestamp: t0, lcp: 800 },
    { timestamp: t0 + 60_000, lcp: 1200 },
    { timestamp: t0 + 1800_000, lcp: 3200 },
    { timestamp: t0 + 1860_000, lcp: 4200 },
  ];
  const { bucketMs, buckets } = splunk.buildTrendBuckets(pts, { min: t0, max: t0 + 1860_000 });
  assert.ok(bucketMs >= 60_000);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].count, 2);
  assert.equal(buckets[0].status, 'good');
  assert.equal(buckets[1].count, 2);
  assert.equal(buckets[1].status, 'ni');
  assert.ok(buckets[1].p75 > buckets[0].p75);

  const custom = splunk.buildTrendBuckets(pts, { min: t0, max: t0 + 1860_000 }, { bucketMs: 60_000 });
  assert.equal(custom.bucketMs, 60_000);
  assert.equal(custom.buckets.length, 4);
  const granOpts = splunk.trendGranularityOptions({ min: t0, max: t0 + 7 * 24 * 3600_000 });
  assert.ok(granOpts.some((o) => o.label === '6 hr'));
  assert.ok(granOpts.some((o) => o.label === '1 day'));
});

test('sampleTimelinePoints preserves proportional Good/NI/Poor points and pinned selection on dense datasets', () => {
  const pts = [];
  for (let i = 0; i < 3000; i += 1) {
    const status = i < 1500 ? 'good' : i < 2400 ? 'ni' : 'poor';
    const lcp = status === 'good' ? 1200 : status === 'ni' ? 3200 : 5000 + i;
    pts.push({ index: i, status, lcp, bot: i === 2999 ? 'Tokowaka' : null });
  }
  const { points, sampled } = splunk.sampleTimelinePoints(pts, 300, 42);
  assert.equal(sampled, true);
  assert.equal(points.length, 300);
  assert.ok(points.some((p) => p.index === 42), 'pinned point preserved');
  assert.ok(points.some((p) => p.index === 2999), 'bot point preserved');
  const counts = { good: 0, ni: 0, poor: 0 };
  for (const p of points) if (!p.bot) counts[p.status] += 1;
  assert.ok(counts.good >= 100, `expected proportional good dots, got ${counts.good}`);
  assert.ok(counts.ni >= 50, `expected proportional ni dots, got ${counts.ni}`);
  assert.ok(counts.poor >= 40, `expected proportional poor dots, got ${counts.poor}`);
});

test('formatMsOrSec and extreme LCP outlier clues handle multi-minute background-tab events', () => {
  assert.equal(splunk.formatMsOrSec(950), '950\u00a0ms');
  assert.equal(splunk.formatMsOrSec(3450), '3.45\u00a0s');
  assert.equal(splunk.formatMsOrSec(125_000), '2.1\u00a0min');
  assert.equal(splunk.formatMsOrSec(3_638_020), '1h\u00a01m');
  const clues = splunk.eventDriverClues({ lcp: 3_638_020, downlink: 10, lcpSectionOne: true, device: 'desktop' });
  assert.ok(clues.some((c) => /background-opened tab/i.test(c)));
});
