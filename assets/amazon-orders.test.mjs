import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// Classic browser scripts (UMD): importing them attaches to globalThis.
await import('./form-pages.js');
await import('./page-reader.js');
const PR = globalThis.CKPageReader;
const FP = globalThis.CKFormPages;

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/amazon/${name}`, import.meta.url), 'utf8'));
const clone = (x) => JSON.parse(JSON.stringify(x));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (rows) => rows.reduce((a, r) => a + FP.toCents(r.amount), 0);
const qtySum = (rows) => rows.reduce((a, r) => a + Number(r.qty), 0);

// Units as expandFilesToPages makes them; files: [{ name, kind, pages: [body], delays? }]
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

// Real client pipeline: makePageReader (mocked API, 3 at a time) ->
// mergePassByFile -> mergeExtractionsByFile -> planRrPages.
async function runPipeline(files) {
  const finished = [];
  const readOne = PR.makePageReader({
    api: async (blob, unit) => {
      await sleep(blob.delay);
      finished.push(`${unit.fileIndex}:${unit.pageNumber}`);
      return clone(blob.body);
    },
    fromApi: PR.normalizeApiData
  });
  const pass = await PR.readAllPages(unitsFor(files), readOne, { concurrency: 3 });
  const merged = PR.mergePassByFile(pass, FP.mergeExtractionsByFile);
  const plan = FP.planRrPages(merged.items, merged.tax);
  return { pass, merged, plan, finished };
}

const REAL = load('real-9page.json');
const realFile = (pages = REAL.pages, delays = true) => ({
  name: REAL.file, pages: pages.map((p) => p.body), delays: delays ? pages.map((p) => p.delayMs) : []
});

function assertRealOrder(merged, plan) {
  const X = REAL.expected;
  const items = merged.items;
  assert.equal(items.length, 30, '30 rows: the page-3 fragment is not a row, no shipping row');
  assert.equal(qtySum(items), 34);
  assert.ok(items.every((r) => !/^\s*\d+\s*of\s*:/i.test(r.desc)), 'no "N of:" left');
  assert.ok(!items.some((r) => r.adjustment), 'S&H + Free Shipping cancel: no row');
  assert.ok(items.every((r) => !('continues_previous' in r) && !('of_qty' in r)), 'internal markers removed');
  assert.equal(cents(items), 72763, 'rows add up to 727.63 exactly');
  const bigi = items.find((r) => r.desc.startsWith('BIGIVACA'));
  assert.deepEqual([bigi.qty, bigi.unit_price, bigi.amount], ['3', '16.99', '50.97']);
  const fun = items.find((r) => r.desc.startsWith('Funwares'));
  assert.ok(fun.desc.endsWith('Fi ts Most Car Cup Holders, Viral Gag Gift for Coffee Lovers, Dads & the Office'), fun.desc);
  assert.equal(fun.amount, '19.72');

  const rec = merged.receipts[0];
  assert.equal(rec.usesOrderNumbers, true);
  assert.deepEqual(rec.orders.map((o) => o.orderNumber), X.orders.map((o) => o.order_number));
  assert.deepEqual(rec.orders.map((o) => o.pageNumbers), X.orders.map((o) => o.pages));
  assert.deepEqual(rec.orders.map((o) => FP.formatCents(o.itemsCents)), X.orders.map((o) => o.items));
  assert.deepEqual(rec.orders.map((o) => o.itemCount), X.orders.map((o) => o.lines));
  assert.deepEqual(rec.orders.map((o) => FP.formatCents(o.taxCents)), X.orders.map((o) => o.tax));
  assert.deepEqual(rec.orders.map((o) => o.taxMode), ['pre-tax', 'pre-tax', 'pre-tax', 'pre-tax']);
  assert.deepEqual(rec.orders.map((o) => o.deductTaxCents), [0, 0, 0, 0]);
  assert.equal(rec.taxCents, 5874);
  assert.equal(rec.deductTaxCents, 0);
  assert.equal(rec.notDeductedTaxCents, 5874);

  assert.equal(merged.tax, '', 'tax deducted: 0');
  assert.equal(merged.taxPrinted, '58.74');
  assert.equal(merged.taxNotDeducted, '58.74');
  assert.equal(merged.orderCount, 4);
  assert.deepEqual(FP.totalMismatchWarnings(merged.receipts), [], 'no warnings');
  assert.deepEqual(FP.taxNotDeductedNotes(merged.receipts),
    ['Tax $58.74 is on the receipt but not in these amounts, so none is deducted.']);
  assert.equal(FP.taxCountNote(merged.receipts), 'Tax counted once per order (4 orders).');
  assert.equal(plan.subtotalCents, 72763);
  assert.equal(plan.taxCents, 0);
  assert.equal(FP.formatCents(plan.reimbursableCents), X.reimbursable);
  assert.equal(merged.vendor, 'Amazon.com');
  assert.equal(merged.date, '2026-12-08');
  // the live form before the fix
  assert.notEqual(plan.reimbursableCents, 68505);
}

test('real 9-page file, 4 orders: 30 rows, 34 units, reimbursable 727.63, tax 58.74 not deducted', async () => {
  const { merged, plan, finished } = await runPipeline([realFile()]);
  assert.notDeepEqual(finished, finished.slice().sort(), 'pages finished out of order');
  assertRealOrder(merged, plan);
});

test('real file: any completion order and any upload page order give the same result', async () => {
  // different delays -> different completion orders
  for (const seed of [1, 7, 13]) {
    const pages = REAL.pages.map((p, i) => ({ ...p, delayMs: ((i + 1) * seed * 17) % 50 }));
    const { merged, plan } = await runPipeline([realFile(pages)]);
    assertRealOrder(merged, plan);
  }
  // entries handed to the merge shuffled: it sorts by page number
  const entries = REAL.pages.map((p) => ({ value: PR.normalizeApiData(clone(p.body)), fileIndex: 0, fileName: REAL.file, pageNumber: p.page }));
  const shuffled = [entries[8], entries[3], entries[0], entries[6], entries[2], entries[5], entries[1], entries[7], entries[4]];
  const m = FP.mergeExtractionsByFile(shuffled);
  assertRealOrder(m, FP.planRrPages(m.items, m.tax));
});

test('real file: order 1 grand total cut by the page break -> total before tax decides, not deducted', async () => {
  assert.equal(REAL.pages[3].body.total, '', 'fixture: page 4 has no grand total');
  const m1 = (await runPipeline([realFile()])).merged;
  assert.equal(m1.receipts[0].orders[0].printedTotalCents, null);
  assert.equal(m1.receipts[0].orders[0].deductTaxCents, 0);
  // with the grand total printed it is still not deducted
  const pages = clone(REAL.pages);
  pages[3].body.total = '364.00';
  const { merged, plan } = await runPipeline([realFile(pages)]);
  assertRealOrder(merged, plan);
  assert.equal(merged.receipts[0].orders[0].printedTotalCents, 36400);
});

test('real file without continues_previous: the first unpriced row of a page is still a fragment', async () => {
  const pages = clone(REAL.pages);
  delete pages[2].body.items[0].continues_previous;
  const { merged, plan } = await runPipeline([realFile(pages)]);
  assertRealOrder(merged, plan);
});

test('real file as the old server replied: "3 of:" kept, amount = unit price, no qty', async () => {
  const pages = clone(REAL.pages);
  const b = pages[1].body.items[2];
  Object.assign(b, { desc: '3 of: ' + b.desc, qty: '', amount: '16.99' });
  const m = pages[6].body.items[0];
  Object.assign(m, { desc: '3 of: ' + m.desc, amount: '35.95' });
  const { merged, plan } = await runPipeline([realFile(pages)]);
  assertRealOrder(merged, plan);
});

test('order mismatch warns and names the order; matching orders stay quiet', async () => {
  const pages = clone(REAL.pages);
  pages[4].body.items.pop();                                   // order 2 loses its 19.93 line
  const { merged } = await runPipeline([realFile(pages)]);
  assert.deepEqual(FP.totalMismatchWarnings(merged.receipts),
    ['Check: order 114-5338886-3130663 prints a total before tax of $165.14, but its items add up to $145.21.']);
  // nothing fits that order -> old behaviour for it only: its tax is deducted
  assert.equal(merged.receipts[0].orders[1].taxMode, 'unknown');
  assert.equal(merged.tax, '11.66');
  assert.deepEqual(merged.receipts[0].orders.map((o) => o.mismatch), [false, true, false, false]);
});

test('no summary page in an order: its pages\' taxes (separate shipments) are added up', () => {
  const pg = (n, order, tax, items, extra = {}) => ({
    value: { vendor: 'Amazon.com', order_number: order, items, tax, total: '', ...extra }, fileIndex: 0, fileName: 'o.pdf', pageNumber: n
  });
  const it = (a) => ({ desc: 'x', qty: '1', amount: a });
  const m = FP.mergeExtractionsByFile([
    pg(1, '111-1111111-1111111', '1.00', [it('10.00')]),
    pg(2, '', '2.00', [it('20.00')]),
    pg(3, '222-2222222-2222222', '0.50', [it('5.00')])
  ]);
  assert.deepEqual(m.receipts[0].orders.map((o) => [o.orderNumber, o.taxCents]), [['111-1111111-1111111', 300], ['222-2222222-2222222', 50]]);
  assert.equal(m.tax, '3.50', 'no totals printed -> old behaviour: deduct');
  // a page that only repeats the same tax + total counts once
  const r = FP.mergeExtractionsByFile([
    pg(1, '111-1111111-1111111', '2.03', [it('10.00')], { total: '12.03' }),
    pg(2, '', '2.03', [], { total: '12.03' })
  ]);
  assert.equal(r.receipts[0].taxCents, 203);
  assert.equal(r.tax, '');
});

test('pages before the first order number form their own group', () => {
  const m = FP.mergeExtractionsByFile([
    { value: { items: [{ desc: 'cover', amount: '1.00' }], tax: '0.10', total: '' }, fileIndex: 0, pageNumber: 1 },
    { value: { order_number: 'Order # 333-3333333-3333333', items: [{ desc: 'a', amount: '2.00' }], tax: '0.20', total: '2.20', is_order_summary: true }, fileIndex: 0, pageNumber: 2 }
  ]);
  assert.deepEqual(m.receipts[0].orders.map((o) => o.orderNumber), ['', '333-3333333-3333333']);
  assert.equal(m.tax, '0.10', 'only the unknown group deducts');
  assert.equal(FP.taxCountNote(m.receipts), 'Tax counted once per order (1 order) and once per other receipt.');
});

test('no order numbers anywhere: old once-per-file rule unchanged', () => {
  const pages = REAL.pages.map((p) => ({ ...clone(p.body), order_number: '' }));
  const m = FP.mergeExtractionsByFile(pages.map((value, i) => ({ value, fileIndex: 0, fileName: REAL.file, pageNumber: i + 1 })));
  const rec = m.receipts[0];
  assert.equal(rec.usesOrderNumbers, false);
  assert.equal(rec.orders.length, 1);
  assert.equal(rec.taxCents, 860, 'last summary page wins (old rule)');
  assert.equal(m.items.length, 30, 'fragment merge and amount fixes still apply');
  assert.equal(FP.taxCountNote(m.receipts), 'Tax counted once per receipt.');
});

test('two files: the 9-page order file + a plain receipt add up', async () => {
  const plain = { vendor: 'Fake Grocery', date: '2026-12-09', items: [{ desc: 'Paper plates', qty: '1', amount: '10.70' }], tax: '0.70', tax_line: 'Sales tax', total: '10.70' };
  const { merged, plan } = await runPipeline([realFile(), { name: 'grocery.jpg', kind: 'image', pages: [plain] }]);
  assert.equal(merged.items.length, 31);
  assert.equal(merged.items[30].desc, 'Paper plates');
  assert.equal(merged.tax, '0.70', 'only the tax-included receipt deducts');
  assert.equal(merged.taxPrinted, '59.44');
  assert.equal(plan.reimbursableCents, 72763 + 1000);
  assert.deepEqual(FP.taxNotDeductedNotes(merged.receipts),
    [`${REAL.file}: Tax $58.74 is on the receipt but not in these amounts, so none is deducted.`]);
  assert.equal(FP.taxCountNote(merged.receipts), 'Tax counted once per order (4 orders) and once per other receipt.');
  assert.deepEqual(FP.totalMismatchWarnings(merged.receipts), []);
});

// ── Public samples ──────────────────────────────────────────────────────
for (const name of ['bizinv2016', 'bizinv2018', 'csus', 'hays']) {
  test(`public sample ${name}`, async () => {
    const fx = load(`samples/${name}.json`);
    const X = fx.expected;
    const { merged, plan } = await runPipeline([{ name: fx.file, pages: fx.pages }]);
    if (X.rows) assert.deepEqual(merged.items.map((r) => [r.desc, r.qty, r.amount]), X.rows);
    if (X.row_count) assert.equal(merged.items.length, X.row_count);
    if (X.qty2_rows) assert.equal(merged.items.filter((r) => r.qty === '2').length, X.qty2_rows);
    assert.ok(!merged.items.some((r) => /promo/i.test(r.desc)), 'no "Promos & discounts" row');
    assert.equal(FP.formatCents(cents(merged.items)), X.items);
    assert.equal(merged.taxPrinted, X.tax_printed);
    assert.equal(merged.tax, X.tax_deducted);
    assert.equal(merged.taxNotDeducted, X.tax_not_deducted);
    assert.equal(merged.total, X.total);
    assert.equal(FP.formatCents(plan.reimbursableCents), X.reimbursable);
    assert.deepEqual(FP.totalMismatchWarnings(merged.receipts), []);
    // same result without any order number (old rule)
    const plainPages = fx.pages.map((b) => ({ ...b, order_number: '' }));
    const old = (await runPipeline([{ name: fx.file, pages: plainPages }])).merged;
    assert.deepEqual(old.items, merged.items);
    assert.equal(old.tax, merged.tax);
  });
}

test('defensive: summary labels read as items are not product rows (old 2018 reply shape)', async () => {
  const p1 = {
    vendor: 'Amazon Business', date: '', tax: '2.03', tax_line: 'Tax $2.03', total: '35.86',
    items: [
      { desc: 'Badge reels', qty: '1', amount: '16.65', unit_price: '16.65' },
      { desc: 'Vacuum belt', qty: '1', amount: '5.20', unit_price: '5.20' },
      { desc: 'Promos & discounts', qty: '1', amount: '0.00', unit_price: '' },
      { desc: 'Shipping & handling', qty: '1', amount: '4.99', unit_price: '' }
    ]
  };
  const p2 = { vendor: 'Amazon Business', date: '2018-10-18', items: [{ desc: 'Dust cup filter', qty: '1', amount: '6.99', unit_price: '6.99' }], tax: '2.03', total: '35.86' };
  const { merged, plan } = await runPipeline([{ name: 'inv.pdf', pages: [p1, p2] }]);
  assert.deepEqual(merged.items.map((r) => [r.desc, r.amount]),
    [['Badge reels', '16.65'], ['Vacuum belt', '5.20'], ['Dust cup filter', '6.99'], ['Shipping & handling', '4.99']]);
  assert.equal(merged.tax, '');
  assert.equal(FP.formatCents(plan.reimbursableCents), '33.83');
});

test('normalizeApiData carries order_number and continues_previous; qty from "N of:" when missing', () => {
  const n = PR.normalizeApiData({
    vendor: 'Amazon.com', order_number: ' 114-9833586-7633064 ',
    items: [{ desc: '3 of: Bags', qty: '', amount: '', unit_price: '16.99' }, { desc: 'tail text', qty: '', amount: '', unit_price: '', continues_previous: true }]
  });
  assert.equal(n.order_number, '114-9833586-7633064');
  assert.deepEqual(n.items[0], { desc: 'Bags', qty: '3', amount: '50.97', unit_price: '16.99', of_qty: '3' });
  assert.equal(n.items[1].continues_previous, true);
  assert.equal(PR.normalizeApiData({ order_number: 'N/A', items: [] }).order_number, '');
});

test('Amazon Business invoices: "Order #" on every item but ONE invoice summary stays a single receipt', () => {
  const live = (n) => JSON.parse(readFileSync(new URL('./fixtures/amazon/live/' + n + '.json', import.meta.url), 'utf8')).pages;
  for (const [name, total, tax] of [['bizinv2018', 3383, 203], ['hays', 43840, 0]]) {
    const pages = live(name);
    for (const perm of [pages, [...pages].reverse()]) {
      const m = FP.mergeExtractionsByFile(perm.map((value, i) => ({ value: clone(value), fileIndex: 0, fileName: name + '.pdf', pageNumber: i + 1 })));
      const rec = m.receipts[0];
      assert.equal(rec.usesOrderNumbers, false, name);
      assert.equal(rec.itemsCents, total, name);
      assert.equal(m.items.filter((r) => /shipping/i.test(r.desc)).length <= 1, true, name + ': shipping row once');
      assert.equal(rec.mismatch, false, name);
      assert.deepEqual(FP.totalMismatchWarnings(m.receipts), [], name);
      assert.equal(m.tax, '', name + ': pre-tax, nothing deducted');
      assert.equal(rec.taxCents == null ? 0 : rec.taxCents, tax, name);
    }
  }
});
