import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// Classic browser scripts (UMD): importing them attaches to globalThis.
await import('./form-pages.js');
await import('./page-reader.js');
const PR = globalThis.CKPageReader;
const FP = globalThis.CKFormPages;

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/amazon/${name}`, import.meta.url), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (rows) => rows.reduce((a, r) => a + FP.toCents(r.amount), 0);

const ITEM_DESCS = [
  'Sample Orange Training Cones, 9 inch, Set of 50',
  'Sample Coach Whistle with Lanyard (6 Pack)',
  'Sample Electrolyte Drink Mix, 30 Count',
  'Sample Mesh Equipment Bag, Large, Black',
  'Sample Digital Stopwatch, 4 Pack'
];

// Units as expandFilesToPages makes them; files: [{ name, kind, pages: [body...], delays? }]
function unitsFor(files) {
  const units = [];
  files.forEach((f, fi) => {
    f.pages.forEach((body, p) => {
      units.push({
        index: units.length, fileIndex: fi, fileName: f.name, kind: f.kind || 'pdf',
        pageNumber: p + 1, pageCount: f.pages.length, key: `${f.name}|1|1#p${p + 1}`,
        label: f.pages.length > 1 ? `${f.name} p${p + 1}` : f.name,
        getBlob: async () => ({ body, delay: (f.delays || [])[p] || 0 })
      });
    });
  });
  return units;
}

// The real client pipeline: read every unit through makePageReader with a
// mocked API, merge per file, plan the reimbursement form.
async function runPipeline(files, extra = {}) {
  const finished = [];
  const readOne = PR.makePageReader({
    api: async (blob, unit) => {
      await sleep(blob.delay);
      finished.push(unit.pageNumber);
      return JSON.parse(JSON.stringify(blob.body));
    },
    fromApi: PR.normalizeApiData,
    ...extra
  });
  const pass = await PR.readAllPages(unitsFor(files), readOne, { concurrency: 3 });
  const merged = PR.mergePassByFile(pass, FP.mergeExtractionsByFile);
  const plan = FP.planRrPages(merged.items, merged.tax);
  return { pass, merged, plan, finished };
}

function assertAmazonOrder(merged, plan) {
  const descs = merged.items.map((r) => r.desc);
  assert.deepEqual(descs, [...ITEM_DESCS, 'Promotion Applied', 'Subscribe & Save discount'], 'items + 2 discount rows, no shipping row');
  assert.deepEqual(merged.items.slice(5).map((r) => [r.qty, r.amount]), [['1', '-5.00'], ['1', '-0.90']]);
  assert.deepEqual(merged.items.slice(0, 5).map((r) => r.amount), ['25.98', '9.49', '18.00', '19.99', '29.00']);
  assert.equal(merged.vendor, 'Amazon.com');
  assert.equal(merged.date, '2026-12-03');
  assert.equal(cents(merged.items), 9656, 'rows add up to 96.56 exactly');
  assert.equal(merged.tax, '', 'no tax deducted (amounts are pre-tax)');
  assert.equal(merged.taxPrinted, '7.97', 'order-level tax, never 4.34 / 3.63');
  const rec = merged.receipts[0];
  assert.equal(rec.taxCents, 797);
  assert.equal(rec.deductTaxCents, 0);
  assert.equal(rec.taxMode, 'pre-tax');
  assert.equal(rec.hasOrderSummary, true);
  assert.equal(rec.printedTotalCents, 10453);
  assert.equal(rec.totalBeforeTaxCents, 9656);
  assert.equal(rec.mismatch, false);
  assert.deepEqual(FP.totalMismatchWarnings(merged.receipts), []);
  assert.deepEqual(FP.taxNotDeductedNotes(merged.receipts),
    ['Tax $7.97 is on the receipt but not in these amounts, so none is deducted.']);
  assert.equal(plan.subtotalCents, 9656);
  assert.equal(plan.taxCents, 0);
  assert.equal(plan.reimbursableCents, 9656);
  assert.equal(FP.formatCents(plan.reimbursableCents), '96.56');
}

test('Amazon text PDF (3 pages): 5 items + 2 discounts, reimbursable 96.56, no tax deducted', async () => {
  const fx = fixture('text-pdf.json');
  const { merged, plan } = await runPipeline([{ name: fx.file, pages: fx.pages.map((p) => p.body) }]);
  assertAmazonOrder(merged, plan);
  // the old double deduction: 102.46 - 7.97 = 94.49 must not come back
  assert.notEqual(plan.reimbursableCents, 9449);
});

test('Amazon scan PDF: pages finish out of order, same result', async () => {
  const fx = fixture('scan-pdf.json');
  const { merged, plan, finished } = await runPipeline([{
    name: fx.file, pages: fx.pages.map((p) => p.body), delays: fx.pages.map((p) => p.delayMs)
  }]);
  assert.deepEqual(finished, fx.completionOrder, 'the summary page finished first');
  assertAmazonOrder(merged, plan);
});

test('Amazon phone screenshot: one page, amount derived from unit price x qty', async () => {
  const fx = fixture('phone.json');
  assert.ok(fx.pages[0].body.items.every((it) => it.amount === ''), 'fixture has no line totals');
  const { merged, plan } = await runPipeline([{ name: fx.file, kind: 'image', pages: fx.pages.map((p) => p.body) }]);
  assertAmazonOrder(merged, plan);
  assert.equal(merged.items[0].unit_price, '12.99');
  assert.equal(merged.items[0].qty, '2');
});

test('summary page first in file order still decides tax, total and adjustments', async () => {
  const fx = fixture('text-pdf.json');
  const bodies = fx.pages.map((p) => p.body);
  const { merged, plan } = await runPipeline([{ name: fx.file, pages: [bodies[2], bodies[0], bodies[1]] }]);
  assert.equal(cents(merged.items), 9656);
  assert.equal(merged.taxPrinted, '7.97');
  assert.equal(merged.tax, '');
  assert.equal(plan.reimbursableCents, 9656);
  // discount rows come right after this file's items
  assert.deepEqual(merged.items.map((r) => r.desc).slice(5), ['Promotion Applied', 'Subscribe & Save discount']);
});

test('without the summary flag: last page tax, every page adjustment (old rule)', () => {
  const fx = fixture('text-pdf.json');
  const pages = fx.pages.map((p) => ({ ...p.body, is_order_summary: false, adjustments: p.page === 3 ? [] : p.body.adjustments }));
  const m = FP.mergeExtractionsByFile(pages.map((value, i) => ({ value, fileIndex: 0, fileName: fx.file, pageNumber: i + 1 })));
  assert.equal(m.receipts[0].taxCents, 797, 'last page that shows tax');
  assert.equal(cents(m.items), 9656, 'per-shipment discounts as printed');
});

test('tax-included receipt: items add up to the grand total -> tax deducted', () => {
  const m = FP.mergeExtractionsByFile([{
    value: { vendor: 'Fake Market', items: [{ desc: 'Water', qty: '2', amount: '10.00' }, { desc: 'Ice', qty: '1', amount: '5.00' }], tax: '1.20', total: '15.00' },
    fileIndex: 0, fileName: 'market.jpg'
  }]);
  assert.equal(m.receipts[0].taxMode, 'included');
  assert.equal(m.tax, '1.20');
  assert.deepEqual(FP.taxNotDeductedNotes(m.receipts), []);
  assert.equal(m.receipts[0].mismatch, false);
  assert.equal(FP.planRrPages(m.items, m.tax).reimbursableCents, 1380);
});

test('unknown total keeps the old behaviour (deduct the printed tax)', () => {
  const m = FP.mergeExtractionsByFile([{ value: { items: [{ desc: 'A', amount: '10.00' }], tax: '0.80', total: '' }, fileIndex: 0 }]);
  assert.equal(m.receipts[0].taxMode, 'unknown');
  assert.equal(m.tax, '0.80');
});

test('non-zero net shipping adds ONE "Shipping & handling" row', () => {
  const m = FP.mergeExtractionsByFile([{
    value: {
      vendor: 'Amazon.com', is_order_summary: true,
      items: [{ desc: 'Cones', qty: '1', amount: '20.00' }],
      adjustments: [
        { desc: 'Shipping & Handling', amount: '12.99', kind: 'shipping' },
        { desc: 'Free Shipping', amount: '-6.00', kind: 'shipping' },
        { desc: 'Promotion Applied', amount: '-2.00', kind: 'discount' }
      ],
      tax: '1.00', total_before_tax: '24.99', total: '25.99'
    },
    fileIndex: 0, fileName: 'order.pdf'
  }]);
  assert.deepEqual(m.items.map((r) => [r.desc, r.amount]),
    [['Cones', '20.00'], ['Shipping & handling', '6.99'], ['Promotion Applied', '-2.00']]);
  assert.equal(m.tax, '');
  assert.equal(m.receipts[0].mismatch, false);
});

test('two files: Amazon 3-page PDF + plain receipt', async () => {
  const fx = fixture('text-pdf.json');
  const plain = { vendor: 'Fake Sports Shop', date: '2026-12-05', items: [{ desc: 'Pinnies', qty: '1', amount: '10.70' }], tax: '0.70', tax_line: 'Sales tax', total: '10.70' };
  const { merged, plan } = await runPipeline([
    { name: fx.file, pages: fx.pages.map((p) => p.body) },
    { name: 'shop.jpg', kind: 'image', pages: [plain] }
  ]);
  assert.equal(merged.vendor, 'Amazon.com');
  assert.deepEqual(merged.items.map((r) => r.desc), [...ITEM_DESCS, 'Promotion Applied', 'Subscribe & Save discount', 'Pinnies']);
  assert.deepEqual(merged.receipts.map((r) => r.taxMode), ['pre-tax', 'included']);
  assert.equal(merged.tax, '0.70', 'only the plain receipt\'s (included) tax is deducted');
  assert.equal(merged.taxPrinted, '8.67');
  assert.equal(plan.reimbursableCents, 9656 + 1000);
  assert.deepEqual(FP.taxNotDeductedNotes(merged.receipts),
    ['amazon-invoice-text.pdf: Tax $7.97 is on the receipt but not in these amounts, so none is deducted.']);
  assert.deepEqual(FP.totalMismatchWarnings(merged.receipts), []);
});

test('printed total before tax is checked first; a real mismatch still warns', () => {
  const m = FP.mergeExtractionsByFile([{
    value: { items: [{ desc: 'A', amount: '50.00' }], total_before_tax: '60.00', is_order_summary: true, tax: '', total: '' },
    fileIndex: 0, fileName: 'x.pdf'
  }]);
  assert.equal(m.receipts[0].mismatch, true);
  assert.deepEqual(FP.totalMismatchWarnings(m.receipts), ['Check: x.pdf prints a total before tax of $60.00, but its items add up to $50.00.']);
});

test('normalizeApiData: strips "2 of:", derives amount, carries the new fields', () => {
  const n = PR.normalizeApiData({
    vendor: 'Amazon.com', items: [{ desc: '2 of: Cones', qty: '2', amount: '', unit_price: '$12.99' }, { desc: 'Bag', qty: 3, unit_price: '19.99' }],
    adjustments: [{ desc: 'Promotion Applied', amount: '-$5.00', kind: 'discount' }, { desc: 'Odd', amount: '1', kind: 'weird' }, { desc: 'blank', amount: '' }],
    is_order_summary: true, total_before_tax: '$96.56', tax: '7.97', total: '104.53'
  });
  assert.deepEqual(n.items, [{ desc: 'Cones', qty: '2', amount: '25.98', unit_price: '12.99', of_qty: '2' }, { desc: 'Bag', qty: '3', amount: '59.97', unit_price: '19.99' }]);
  assert.equal(n.order_number, '');
  assert.deepEqual(n.adjustments, [{ desc: 'Promotion Applied', amount: '-5.00', kind: 'discount' }, { desc: 'Odd', amount: '1.00', kind: 'other' }]);
  assert.equal(n.is_order_summary, true);
  assert.equal(n.total_before_tax, '96.56');
  // old replies (no new fields) still work
  const old = PR.normalizeApiData({ vendor: 'V', items: [{ desc: 'x', qty: '1', amount: '1.00' }], tax: '', total: '' });
  assert.deepEqual(old.adjustments, []);
  assert.equal(old.is_order_summary, false);
  assert.equal(old.total_before_tax, '');
});

test('merge-level amount fallback and prefix strip (no normalizeApiData)', () => {
  const m = FP.mergeExtractionsByFile([{ desc: '4 of: Stopwatch', qty: '4', unit_price: '7.25' }].map((it) => ({ items: [it] })));
  assert.deepEqual(m.items, [{ desc: 'Stopwatch', qty: '4', unit_price: '7.25', amount: '29.00' }]);
});

test('negative rows print as "-5.00" in the amount and rate columns', () => {
  const plan = FP.planRrPages([{ desc: 'Item', qty: '1', amount: '10.00' }, { desc: 'Promotion Applied', qty: '1', amount: '-5.00' }], '');
  const row = plan.pages[0].rows[1];
  assert.equal(row.cents, -500);
  assert.equal(FP.formatCents(row.cents), '-5.00');
  assert.equal(FP.formatCents(FP.rateCents(row.cents, 1)), '-5.00', 'rate of a qty-1 row equals the amount');
  assert.equal(FP.pdfSafeText(FP.formatCents(row.cents)), '-5.00');
  assert.equal(plan.reimbursableCents, 500);
});

// ── Tall screenshots ────────────────────────────────────────────────────
// Synthetic screenshot: 26px text lines every 40px, blank in between.
const textRows = (y) => (y % 40) >= 7 && (y % 40) < 33;
const blankFn = (y) => !textRows(y);

function assertCover(tiles, H) {
  assert.equal(tiles[0].top, 0);
  assert.equal(tiles[tiles.length - 1].bottom, H);
  for (let i = 1; i < tiles.length; i++) assert.equal(tiles[i].top, tiles[i - 1].bottom, 'no gap, no overlap');
  tiles.forEach((t) => assert.ok(t.bottom > t.top));
}

test('planTiles: 1170x3987 -> 3-4 tiles, cut only at blank rows, <= 1.6x width', () => {
  const tiles = PR.planTiles(1170, 3987, blankFn);
  assert.ok(tiles.length >= 3 && tiles.length <= 4, `got ${tiles.length}`);
  assertCover(tiles, 3987);
  tiles.forEach((t) => assert.ok(t.bottom - t.top <= 1.6 * 1170, `tile ${t.bottom - t.top}px tall`));
  tiles.slice(1).forEach((t) => assert.ok(blankFn(t.top), `cut at ${t.top} is a blank row`));
});

test('planTiles: no blank rows -> cut at the targets, still full cover', () => {
  const tiles = PR.planTiles(1170, 3987, () => false);
  assert.equal(tiles.length, 3);
  assertCover(tiles, 3987);
  tiles.forEach((t) => assert.ok(t.bottom - t.top <= 1.6 * 1170));
});

test('planTiles: short images are one tile; other sizes cover with no overlap', () => {
  assert.deepEqual(PR.planTiles(1170, 1500, blankFn), [{ top: 0, bottom: 1500 }]);
  for (const [w, h] of [[1000, 2300], [1400, 4770], [800, 12000], [1170, 2575]]) {
    const tiles = PR.planTiles(w, h, blankFn);
    assertCover(tiles, h);
    tiles.forEach((t) => assert.ok(t.bottom - t.top <= Math.round(1.6 * w)));
  }
});

test('computeImageScale: tall screenshots keep their width (<= 1400), others as before', () => {
  assert.equal(PR.computeImageScale(1170, 3987), 1, '1170 wide stays 1170 wide');
  const s = PR.computeImageScale(2000, 6000);
  assert.ok(Math.ceil(2000 * s) <= 1400 && Math.ceil(2000 * s) >= 1390);
  const huge = PR.computeImageScale(1400, 40000);
  assert.ok(Math.ceil(1400 * huge) * Math.ceil(40000 * huge) <= PR.MAX_PIXELS);
  assert.equal(PR.computeImageScale(3000, 2000), PR.computeRenderScale(3000, 2000, PR.MAX_DIM, PR.MAX_PIXELS, false));
});

test('tiled image: one unit, one API call per tile, tile extractions merged in order', async () => {
  const fx = fixture('phone.json').pages[0].body;
  // what the API might return for each of 3 tiles of the phone screenshot
  const tileBodies = [
    { vendor: 'Amazon.com', date: '2026-12-03', items: fx.items.slice(0, 3), adjustments: [{ desc: 'Subscribe & Save discount (5%)', amount: '-0.90', kind: 'discount' }], is_order_summary: false, tax: '', total: '' },
    { vendor: '', date: '', items: fx.items.slice(3), adjustments: [], is_order_summary: false, tax: '', total: '' },
    { vendor: '', date: '', items: [], adjustments: fx.adjustments, is_order_summary: true, tax: '7.97', tax_line: 'Estimated tax to be collected', total_before_tax: '96.56', total: '104.53' }
  ];
  const calls = [];
  const readOne = PR.makePageReader({
    tile: async (blob) => (blob.tall ? tileBodies.map((b, i) => ({ i })) : null),
    api: async (blob, unit, info) => { calls.push([blob.i, info && info.tile, info && info.tileCount]); return JSON.parse(JSON.stringify(tileBodies[blob.i])); },
    fromApi: PR.normalizeApiData
  });
  const unit = { fileIndex: 0, fileName: 'phone.png', kind: 'image', pageNumber: 1, pageCount: 1, key: 'phone.png#p1', label: 'phone.png', getBlob: async () => ({ tall: true }) };
  const progress = [];
  const pass = await PR.readAllPages([unit], readOne, { onProgress: (p) => progress.push(PR.formatProgress(p)) });
  assert.deepEqual(calls, [[0, 1, 3], [1, 2, 3], [2, 3, 3]]);
  assert.equal(pass.pages.length, 1);
  assert.ok(progress.includes('Reading page 1 of 1'));
  const one = pass.pages[0].value;
  assert.deepEqual(one.items.map((i) => i.desc), ITEM_DESCS);
  assert.equal(one.is_order_summary, true);
  assert.equal(one.adjustments.length, 4, 'item-level S&S copy dropped: summary tile wins');
  const merged = PR.mergePassByFile(pass, FP.mergeExtractionsByFile);
  const plan = FP.planRrPages(merged.items, merged.tax);
  assertAmazonOrder(merged, plan);
});

test('tiles: a failing tile fails the API read (falls back to OCR); no tile() -> one request', async () => {
  let n = 0;
  const readOne = PR.makePageReader({
    tile: async () => [{ i: 0 }, { i: 1 }],
    api: async (blob) => { n++; if (blob.i === 1) throw new Error('HTTP 500'); return { vendor: 'V', items: [{ desc: 'a', amount: '1' }] }; },
    ocr: async () => ({ vendor: 'OCR', items: [] })
  });
  const r = await readOne({ kind: 'image', getBlob: async () => ({}) });
  assert.equal(r.source, 'ocr');
  assert.equal(n, 2);
  // PDF pages are never tiled
  let tiled = false;
  const pdfRead = PR.makePageReader({ tile: async () => { tiled = true; return [1, 2]; }, api: async () => ({ vendor: 'V', items: [] }) });
  await pdfRead({ kind: 'pdf', getBlob: async () => ({}) });
  assert.equal(tiled, false);
});

test('tile seam: an item cut between its name and its qty/price lines is joined back', () => {
  const merged = PR.mergeTileExtractions([
    { vendor: 'Amazon.com', date: '2026-12-03', items: [
      { desc: 'Sample Whistle', qty: '1', amount: '9.49', unit_price: '9.49' },
      { desc: 'Sample Electrolyte Drink Mix, 30 Count', qty: '1', amount: '', unit_price: '' }], adjustments: [], tax: '', total: '' },
    { items: [
      { desc: '', qty: '3', amount: '18.00', unit_price: '6.00' },
      { desc: 'Sample Mesh Bag', qty: '1', amount: '19.99', unit_price: '19.99' }], adjustments: [], tax: '', total: '' }
  ]);
  assert.equal(merged.items.length, 3);
  assert.deepEqual(merged.items[1], { desc: 'Sample Electrolyte Drink Mix, 30 Count', qty: '3', amount: '18.00', unit_price: '6.00' });
  assert.equal(merged.items[2].desc, 'Sample Mesh Bag');
  assert.equal(merged.__seam, undefined);
});

test('unit price read as the line amount of qty>1 rows is repaired when the printed pre-tax total proves it', () => {
  const m = FP.mergeExtractionsByFile([{
    value: { vendor: 'Amazon.com', is_order_summary: true, total_before_tax: '96.56', tax: '7.97', total: '104.53',
      items: [
        { desc: 'Cones', qty: '2', amount: '25.98', unit_price: '12.99' },
        { desc: 'Whistle', qty: '1', amount: '9.49', unit_price: '9.49' },
        { desc: 'Drink Mix', qty: '3', amount: '6.00', unit_price: '' },
        { desc: 'Bag', qty: '1', amount: '19.99', unit_price: '19.99' },
        { desc: 'Stopwatch', qty: '4', amount: '7.25', unit_price: '' }],
      adjustments: [{ desc: 'Promotion Applied', amount: '-5.00', kind: 'discount' }, { desc: 'Subscribe & Save', amount: '-0.90', kind: 'discount' }] },
    fileIndex: 0, fileName: 'phone.png'
  }]);
  const r = m.receipts[0];
  assert.equal(r.itemsCents, 9656);
  assert.equal(r.mismatch, false);
  assert.deepEqual(r.rows.filter((x) => x.desc === 'Drink Mix' || x.desc === 'Stopwatch').map((x) => x.amount), ['18.00', '29.00']);
  // ambiguous (two different combinations fit) -> left alone
  const amb = FP.mergeExtractionsByFile([{ value: { total_before_tax: '40.00', is_order_summary: true,
    items: [{ desc: 'A', qty: '2', amount: '10.00', unit_price: '' }, { desc: 'B', qty: '2', amount: '10.00', unit_price: '' }, { desc: 'C', qty: '1', amount: '10.00', unit_price: '' }] }, fileIndex: 0, fileName: 'a.pdf' }]);
  assert.equal(amb.receipts[0].itemsCents, 3000);
});
