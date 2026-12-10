import assert from 'node:assert/strict';
import test from 'node:test';

// Classic browser scripts (UMD): importing them attaches to globalThis.
await import('./form-pages.js');
await import('./page-reader.js');
const PR = globalThis.CKPageReader;
const FP = globalThis.CKFormPages;

// ── Fakes (no real files, no network) ──────────────────────────────────────
let fileSeq = 0;
function fakeFile(name, type) {
  fileSeq++;
  return { name, type, size: 1000 + fileSeq, lastModified: 1700000000000 + fileSeq };
}
const img = (n) => fakeFile(`photo-${n}.jpg`, 'image/jpeg');
const pdf = (name) => fakeFile(name, 'application/pdf');

// Fake pdf.js wrapper: numPages from a map, renderPage records calls.
function fakePdfDeps(pagesByName, log = { opened: [], rendered: [], live: 0, maxLive: 0 }) {
  return {
    log,
    openPdf: async (file) => {
      log.opened.push(file.name);
      const n = pagesByName[file.name];
      if (n == null) throw new Error('corrupt PDF');
      return {
        numPages: n,
        renderPage: async (k) => {
          log.rendered.push(`${file.name}#${k}`);
          return { type: 'image/jpeg', from: `${file.name} p${k}` };
        },
        destroy: () => log.opened.push(`destroyed ${file.name}`)
      };
    },
    convertHeic: async (file) => ({ type: 'image/jpeg', from: `heic:${file.name}` }),
    prepareImage: async (blob) => ({ type: 'image/jpeg', from: blob.from || blob.name })
  };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

// 4 items per page; the item names say which page they came from.
function pageItems(pageNo, n = 4) {
  return Array.from({ length: n }, (_, j) => ({
    desc: `Sample Item P${pageNo}-L${j + 1}`, qty: String((j % 3) + 1), amount: ((j + 1) * 2.5 * ((j % 3) + 1)).toFixed(2)
  }));
}

// ── Expansion ──────────────────────────────────────────────────────────────
test('a 15-page PDF becomes 15 page units with labels, rendered lazily', async () => {
  const f = pdf('invoice.pdf');
  const deps = fakePdfDeps({ 'invoice.pdf': 15 });
  const units = await PR.expandFilesToPages([f], deps);
  assert.equal(units.length, 15);
  assert.deepEqual(units.map((u) => u.pageNumber), Array.from({ length: 15 }, (_, i) => i + 1));
  assert.equal(units[4].label, 'invoice.pdf p5');
  assert.equal(units[14].label, 'invoice.pdf p15');
  assert.ok(units.every((u, i) => u.index === i && u.pageCount === 15 && u.kind === 'pdf'));
  assert.equal(new Set(units.map((u) => u.key)).size, 15, 'unique page keys');
  assert.equal(deps.log.rendered.length, 0, 'nothing rendered until a page is read');
  const blob = await units[9].getBlob();
  assert.equal(blob.from, 'invoice.pdf p10');
  assert.deepEqual(deps.log.rendered, ['invoice.pdf#10']);
  units.release();
  assert.ok(deps.log.opened.includes('destroyed invoice.pdf'));
});

test('a 40-page PDF is not capped', async () => {
  const units = await PR.expandFilesToPages([pdf('big.pdf')], fakePdfDeps({ 'big.pdf': 40 }));
  assert.equal(units.length, 40);
});

test('15 images become 15 units in upload order', async () => {
  const files = Array.from({ length: 15 }, (_, i) => img(i + 1));
  const units = await PR.expandFilesToPages(files, fakePdfDeps({}));
  assert.equal(units.length, 15);
  assert.deepEqual(units.map((u) => u.label), files.map((f) => f.name));
  assert.ok(units.every((u) => u.kind === 'image' && u.pageCount === 1));
});

test('9 images + a 6-page PDF = 15 units, files then pages in order', async () => {
  const imgs = Array.from({ length: 5 }, (_, i) => img(i + 1));
  const more = Array.from({ length: 4 }, (_, i) => img(i + 6));
  const p = pdf('order.pdf');
  const units = await PR.expandFilesToPages([...imgs, p, ...more], fakePdfDeps({ 'order.pdf': 6 }));
  assert.equal(units.length, 15);
  assert.deepEqual(units.map((u) => u.label), [
    ...imgs.map((f) => f.name),
    'order.pdf p1', 'order.pdf p2', 'order.pdf p3', 'order.pdf p4', 'order.pdf p5', 'order.pdf p6',
    ...more.map((f) => f.name)
  ]);
  assert.deepEqual(units.map((u) => u.fileIndex), [0, 1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 6, 7, 8, 9]);
});

test('HEIC photos are converted to JPEG before reading', async () => {
  const h = fakeFile('IMG_0001.HEIC', 'image/heic');
  const h2 = fakeFile('IMG_0002.heif', '');
  const deps = fakePdfDeps({});
  const units = await PR.expandFilesToPages([h, h2], deps);
  assert.deepEqual(units.map((u) => u.kind), ['heic', 'heic']);
  const blob = await units[0].getBlob();
  assert.equal(blob.type, 'image/jpeg');
  assert.equal(blob.from, 'heic:IMG_0001.HEIC');
});

test('HEIC falls back to the browser decoder when heic2any fails', async () => {
  const deps = fakePdfDeps({});
  deps.convertHeic = async () => { throw new Error('heic2any failed'); };
  const [u] = await PR.expandFilesToPages([fakeFile('a.heic', 'image/heic')], deps);
  assert.equal((await u.getBlob()).from, 'a.heic');
});

test('a PDF that cannot be opened becomes one failed unit, not a crash', async () => {
  const units = await PR.expandFilesToPages([img(1), pdf('broken.pdf'), img(2)], fakePdfDeps({}));
  assert.equal(units.length, 3);
  assert.match(units[1].error, /corrupt/);
  const pass = await PR.readAllPages(units, async (u) => ({ items: [{ desc: u.label, amount: '1.00' }] }));
  assert.deepEqual(pass.failed.map((f) => f.label), ['broken.pdf']);
  assert.equal(pass.pages[0].ok && pass.pages[2].ok, true);
});

test('render scale: longest side ~1800px and never over 12M pixels', () => {
  // Letter page in points is scaled up for readability.
  const s = PR.computeRenderScale(612, 792, 1800, 12e6, true);
  assert.ok(Math.ceil(792 * s) <= 1800 && Math.ceil(792 * s) >= 1795);
  // A big photo is scaled down.
  const s2 = PR.computeRenderScale(4032, 3024, 1800, 12e6, false);
  assert.ok(Math.ceil(4032 * s2) <= 1800);
  // A very tall-and-wide poster page hits the pixel cap instead.
  const s3 = PR.computeRenderScale(5000, 5000, 4000, 12e6, true);
  assert.ok(Math.ceil(5000 * s3) * Math.ceil(5000 * s3) <= 12e6);
  // Small photos are not upscaled.
  assert.equal(PR.computeRenderScale(800, 600, 1800, 12e6, false), 1);
});

// ── Reading pool ───────────────────────────────────────────────────────────
function units15() {
  return Array.from({ length: 15 }, (_, i) => ({ index: i, key: 'k' + i, label: `invoice.pdf p${i + 1}`, pageNumber: i + 1 }));
}

test('out-of-order completion still merges in page order', async () => {
  const units = units15();
  const finished = [];
  const pass = await PR.readAllPages(units, async (u) => {
    await tick((15 - u.pageNumber) * 2);   // later pages finish first
    finished.push(u.pageNumber);
    return { vendor: 'Fake Vendor', items: pageItems(u.pageNumber) };
  }, { concurrency: 3 });
  assert.notDeepEqual(finished, [...finished].sort((a, b) => a - b), 'completion order really was scrambled');
  const merged = PR.mergePass(pass, FP.mergeExtractions);
  assert.equal(merged.items.length, 60);
  assert.deepEqual(merged.items.map((it) => it.desc), Array.from({ length: 15 }, (_, p) => pageItems(p + 1).map((it) => it.desc)).flat());
});

test('60 items from 15 pages are all kept, "Sample Item P15-L4" last, no duplicates', async () => {
  const pass = await PR.readAllPages(units15(), async (u) => ({ items: pageItems(u.pageNumber) }));
  const merged = PR.mergePass(pass, FP.mergeExtractions);
  const descs = merged.items.map((it) => it.desc);
  assert.equal(descs.length, 60);
  assert.equal(new Set(descs).size, 60);
  assert.equal(descs[0], 'Sample Item P1-L1');
  assert.equal(descs[59], 'Sample Item P15-L4');
});

test('concurrency never exceeds 3 and every page is read exactly once', async () => {
  let live = 0, maxLive = 0;
  const calls = {};
  await PR.readAllPages(units15(), async (u) => {
    live++; maxLive = Math.max(maxLive, live);
    calls[u.key] = (calls[u.key] || 0) + 1;
    await tick(1 + (u.index % 4));
    live--;
    return { items: [] };
  }, { concurrency: 3 });
  assert.equal(maxLive, 3);
  assert.equal(Object.keys(calls).length, 15);
  assert.ok(Object.values(calls).every((n) => n === 1));
});

test('lazy PDF rendering: at most 3 pages rendered-but-unread at once', async () => {
  const deps = fakePdfDeps({ 'invoice.pdf': 15 });
  const units = await PR.expandFilesToPages([pdf('invoice.pdf')], deps);
  let held = 0, maxHeld = 0;
  await PR.readAllPages(units, async (u) => {
    const blob = await u.getBlob();
    held++; maxHeld = Math.max(maxHeld, held);
    await tick(2);
    held--;
    return { items: [{ desc: blob.from, amount: '1.00' }] };
  }, { concurrency: 3 });
  assert.equal(deps.log.rendered.length, 15);
  assert.ok(maxHeld <= 3);
});

test('a page that fails once is retried and then succeeds (rows not duplicated)', async () => {
  const tries = {};
  const pass = await PR.readAllPages(units15(), async (u) => {
    tries[u.pageNumber] = (tries[u.pageNumber] || 0) + 1;
    if (u.pageNumber === 7 && tries[7] === 1) throw new Error('network blip');
    return { items: pageItems(u.pageNumber) };
  }, { concurrency: 3, retries: 1 });
  assert.equal(tries[7], 2);
  assert.equal(pass.failed.length, 0);
  assert.equal(pass.pages[6].attempts, 2);
  const descs = PR.mergePass(pass, FP.mergeExtractions).items.map((it) => it.desc);
  assert.equal(descs.length, 60);
  assert.equal(new Set(descs).size, 60);
});

test('a permanently failing page is isolated, reported, and Retry merges it back in place', async () => {
  let down = true;
  const calls = {};
  const readOne = async (u) => {
    calls[u.pageNumber] = (calls[u.pageNumber] || 0) + 1;
    if (u.pageNumber === 9 && down) throw new Error('Reader service error 500');
    return { items: pageItems(u.pageNumber) };
  };
  const pass = await PR.readAllPages(units15(), readOne, { concurrency: 3, retries: 1 });
  assert.deepEqual(pass.failed, [{ index: 8, label: 'invoice.pdf p9', error: 'Reader service error 500' }]);
  assert.equal(calls[9], 2, 'retried once inside the pass');
  let merged = PR.mergePass(pass, FP.mergeExtractions);
  assert.equal(merged.items.length, 56);
  assert.equal(PR.formatSummary(pass, merged.items.length), "Read 14 pages - 56 items - 1 page couldn't be read");

  down = false;
  const progress = [];
  const fixed = await PR.retryFailedPages(pass, readOne, { onProgress: (p) => progress.push(p) });
  assert.equal(fixed.failed.length, 0);
  assert.equal(calls[9], 3);
  assert.equal(calls[1], 1, 'pages that already worked are not re-read');
  assert.equal(progress[progress.length - 1].total, 1);
  merged = PR.mergePass(fixed, FP.mergeExtractions);
  const descs = merged.items.map((it) => it.desc);
  assert.equal(descs.length, 60);
  assert.equal(new Set(descs).size, 60);
  assert.deepEqual(descs.slice(32, 36), pageItems(9).map((it) => it.desc), 'page 9 rows sit between page 8 and page 10');
  assert.equal(descs[31], 'Sample Item P8-L4');
  assert.equal(descs[36], 'Sample Item P10-L1');
  assert.equal(descs[59], 'Sample Item P15-L4');
  assert.equal(PR.formatSummary(fixed, 60), 'Read 15 pages - 60 items');
});

test('shouldStop stops starting new pages (skip / files changed)', async () => {
  let stop = false, started = 0;
  const pass = await PR.readAllPages(units15(), async (u) => {
    started++;
    if (u.pageNumber === 2) stop = true;
    await tick(1);
    return { items: [] };
  }, { concurrency: 3, shouldStop: () => stop });
  assert.equal(pass.stopped, true);
  assert.ok(started <= 3);
  assert.equal(pass.pages.length, 15);
});

// ── Progress text ──────────────────────────────────────────────────────────
test('formatProgress / progress callback read "Reading page N of 15"', async () => {
  assert.equal(PR.formatProgress({ done: 4, inFlight: 3, total: 15 }), 'Reading page 5 of 15');
  assert.equal(PR.formatProgress({ done: 0, inFlight: 1, total: 1 }), 'Reading page 1 of 1');
  assert.equal(PR.formatProgress({ done: 14, inFlight: 1, total: 15 }), 'Reading page 15 of 15');
  assert.equal(PR.formatProgress({ done: 15, inFlight: 0, total: 15 }), 'Read 15 pages');
  assert.equal(PR.formatProgress({ done: 1, inFlight: 0, total: 1 }), 'Read 1 page');
  assert.equal(PR.progressPercent({ done: 15, inFlight: 0, total: 15 }), 100);
  assert.equal(PR.progressPercent({ done: 0, inFlight: 0, total: 15 }), 0);

  const seen = [];
  const events = [];
  await PR.readAllPages(units15(), async () => { await tick(1); return { items: [] }; }, {
    concurrency: 3,
    onProgress: (p) => { events.push({ ...p }); seen.push(PR.formatProgress(p)); }
  });
  for (let n = 1; n <= 15; n++) assert.ok(seen.includes(`Reading page ${n} of 15`), `saw page ${n}`);
  assert.equal(seen[seen.length - 1], 'Read 15 pages');
  assert.ok(events.every((e) => e.total === 15 && e.inFlight <= 3 && e.label.startsWith('invoice.pdf p')));
  const dones = events.map((e) => e.done);
  assert.deepEqual(dones, [...dones].sort((a, b) => a - b), 'done never goes backwards');
});

// ── Per-page reader: API first, Tesseract only when the API fails ──────────
function unitWithBlob(label) {
  return { key: label, label, pageNumber: 1, getBlob: async () => ({ type: 'image/jpeg', label }) };
}

test('Tesseract fallback is used only when the API fails or returns nothing', async () => {
  const ocrCalls = [];
  const replies = {
    good: { vendor: 'Fake Supply Co', items: [{ desc: 'Cones', qty: 2, amount: 10, unit_price: 5 }] },
    empty: { items: [] },
    error: { error: 'could not read' }
  };
  const readOne = PR.makePageReader({
    api: async (blob) => {
      if (blob.label === 'down') throw new Error('HTTP 502');
      return replies[blob.label];
    },
    ocr: async (blob) => { ocrCalls.push(blob.label); return { vendor: 'OCR', items: [{ desc: 'OCR row', amount: '1.00' }] }; }
  });
  const good = await readOne(unitWithBlob('good'));
  assert.equal(good.source, 'api');
  assert.deepEqual(good.items, [{ desc: 'Cones', qty: '2', amount: '10.00', unit_price: '5.00' }]);
  assert.deepEqual(ocrCalls, []);
  for (const l of ['empty', 'error', 'down']) {
    const r = await readOne(unitWithBlob(l));
    assert.equal(r.source, 'ocr', l);
  }
  assert.deepEqual(ocrCalls, ['empty', 'error', 'down']);
});

test('a page fails when both the API and Tesseract fail', async () => {
  const readOne = PR.makePageReader({
    api: async () => { throw new Error('HTTP 500'); },
    ocr: async () => null
  });
  await assert.rejects(readOne(unitWithBlob('x')), /HTTP 500|Nothing/);
});

test('page cache: a page read once is not sent to the API again', async () => {
  const store = {};
  let apiCalls = 0;
  const readOne = PR.makePageReader({
    api: async () => { apiCalls++; return { items: [{ desc: 'A', amount: '1' }] }; },
    cache: PR.objectCache(store)
  });
  const u = unitWithBlob('f|1|2#p1');
  await readOne(u);
  await readOne(u);
  assert.equal(apiCalls, 1);
  PR.forgetFile(store, { name: 'f', size: 1, lastModified: 2 });
  assert.deepEqual(Object.keys(store), []);
});

test('oneAtATime serialises calls', async () => {
  let live = 0, max = 0;
  const f = PR.oneAtATime(async (x) => { live++; max = Math.max(max, live); await tick(2); live--; return x * 2; });
  const out = await Promise.all([1, 2, 3, 4].map((x) => f(x)));
  assert.deepEqual(out, [2, 4, 6, 8]);
  assert.equal(max, 1);
});

// ── PRF items ──────────────────────────────────────────────────────────────
test('PRF unit price: unit_price when given, else amount / qty', () => {
  assert.equal(PR.unitPriceOf({ amount: '30.00', qty: '3' }), '10.00');
  assert.equal(PR.unitPriceOf({ amount: '30.00', qty: '3', unit_price: '9.50' }), '9.50');
  assert.equal(PR.unitPriceOf({ amount: '10.00', qty: '3' }), '3.3333');
  assert.equal(PR.unitPriceOf({ amount: '$1,234.50' }), '1234.50');
  assert.deepEqual(PR.toPrfItems([{ desc: ' Balls ', qty: 4, amount: '99.96' }]), [{ desc: 'Balls', price: '24.99', qty: '4' }]);
  // amount/qty that does not divide evenly still totals exactly on the form
  const [row] = PR.toPrfItems([{ desc: 'Odd', qty: '3', amount: '10.00' }]);
  assert.equal(FP.lineTotalCents(row, 'purchase'), 1000);
});

test('PRF planning of 63 read items -> 6 sheets with exact totals', async () => {
  // 15 pages x 4 items + 3 extra on the last page = 63 items
  const units = units15();
  const pass = await PR.readAllPages(units, async (u) => ({ items: pageItems(u.pageNumber, u.pageNumber === 15 ? 7 : 4) }));
  const merged = PR.mergePass(pass, FP.mergeExtractions);
  const rows = PR.toPrfItems(merged.items);
  assert.equal(rows.length, 63);
  const expected = merged.items.reduce((s, it) => s + Math.round(parseFloat(it.amount) * 100), 0);
  const plan = FP.planPrfPages(rows, '12.34');
  assert.ok(plan.pages.length >= 5);
  assert.equal(plan.pages.length, 6);
  assert.equal(plan.itemCount, 63);
  assert.equal(plan.subtotalCents, expected);
  assert.equal(plan.pages.reduce((s, p) => s + p.pageSubtotalCents, 0), expected);
  assert.equal(plan.grandTotalCents, expected + 1234);
  const planned = plan.pages.flatMap((p) => p.rows.map((r) => r.item.desc));
  assert.deepEqual(planned, rows.map((r) => r.desc), 'every row on the form, in order');
});

test('mergeExtractions has no item cap and keeps order across 200 items', () => {
  const results = Array.from({ length: 50 }, (_, p) => ({ items: pageItems(p + 1) }));
  const merged = FP.mergeExtractions(results);
  assert.equal(merged.items.length, 200);
  assert.equal(merged.items[199].desc, 'Sample Item P50-L4');
});

test('appendFilesToPdf copies every page of a 15-page PDF', async () => {
  const added = [];
  const fakeSrc = { getPageIndices: () => Array.from({ length: 15 }, (_, i) => i) };
  const PDFLib = { PDFDocument: { load: async () => fakeSrc } };
  const doc = {
    copyPages: async (src, idx) => idx.map((i) => ({ page: i })),
    addPage: (p) => { added.push(p); return p; }
  };
  const file = { name: 'invoice.pdf', type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(8) };
  const res = await FP.appendFilesToPdf(PDFLib, doc, null, null, [file], null, {});
  assert.equal(res.attached, 1);
  assert.equal(added.length, 15);
  assert.deepEqual(added.map((p) => p.page), Array.from({ length: 15 }, (_, i) => i));
});
