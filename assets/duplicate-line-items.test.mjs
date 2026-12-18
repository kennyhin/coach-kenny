import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

await import('./form-pages.js');
const FP = globalThis.CKFormPages;

// Live /api/extract-reimbursement response for the Stripe-style LumaBooth receipt.
const LIVE = {
  vendor: 'LumaBooth', date: '2026-12-17', total: '18.00', tax: '', tax_line: '',
  items: [
    { desc: 'LumaBooth for Apple (per device)', qty: '1', amount: '18.00', unit_price: '18.00' },
    { desc: 'Dec 17, 2026-Jan 17, 2027', qty: '', amount: '', unit_price: '', continues_previous: true }
  ]
};
const rows = (...results) => FP.mergeExtractionsByFile(results.map((value, i) => ({ value, fileIndex: 0, pageNumber: i + 1 })));
const only = (m) => m.receipts.flatMap((r) => r.rows);

test('single-page Stripe receipt: billing-period fragment is dropped, one row remains', () => {
  const r = only(rows(LIVE));
  assert.equal(r.length, 1);
  assert.equal(r[0].desc, 'LumaBooth for Apple (per device)');
  assert.equal(r[0].amount, '18.00');
});

test('first-page text fragment after an item is appended to it', () => {
  const r = only(rows({ items: [
    { desc: 'Cones', qty: '1', amount: '5.00', unit_price: '5.00' },
    { desc: 'Set of 50', qty: '', amount: '', unit_price: '', continues_previous: true }
  ] }));
  assert.equal(r.length, 1);
  assert.equal(r[0].desc, 'Cones Set of 50');
});

test('first-page fragment with no previous item: blank dropped, text kept', () => {
  assert.equal(only(rows({ items: [{ desc: ' ', qty: '', amount: '', unit_price: '', continues_previous: true }] })).length, 0);
  const r = only(rows({ items: [{ desc: 'tail text', qty: '', amount: '', unit_price: '', continues_previous: true }] }));
  assert.equal(r.length, 1);
});

test('blank OCR row (empty desc, qty 1, no money) is dropped', () => {
  const r = only(rows({ items: [
    { desc: 'LumaBooth for Apple (per device)', qty: '1', amount: '18.00', unit_price: '18.00' },
    { desc: '', qty: '1', amount: '', unit_price: '' }
  ] }));
  assert.equal(r.length, 1);
});

test('payment-history and summary rows are dropped', () => {
  const r = only(rows({ items: [
    { desc: 'LumaBooth for Apple (per device)', qty: '1', amount: '18.00', unit_price: '18.00' },
    { desc: 'Subtotal', qty: '', amount: '18.00', unit_price: '' },
    { desc: 'Amount paid', qty: '', amount: '18.00', unit_price: '' },
    { desc: 'Mastercard - 2826', qty: '1', amount: '18.00', unit_price: '' },
    { desc: 'Payment history', qty: '', amount: '', unit_price: '' }
  ] }));
  assert.deepEqual(r.map((x) => x.desc), ['LumaBooth for Apple (per device)']);
});

test('product names containing summary words or card brands are kept', () => {
  const r = only(rows({ items: [
    { desc: 'Total Gym Resistance Band', qty: '1', amount: '9.00', unit_price: '9.00' },
    { desc: 'Visa gift wrap', qty: '1', amount: '2.00', unit_price: '2.00' }
  ] }));
  assert.equal(r.length, 2);
});

test('helpers', () => {
  assert.ok(FP.isDateOrPeriod('Dec 17, 2026–Jan 17, 2027'));
  assert.ok(FP.isDateOrPeriod('2026-12-17 - 2027-01-17'));
  assert.ok(!FP.isDateOrPeriod('LumaBooth Dec 17, 2026'));
  assert.ok(FP.isNonItemRow('', '', ''));
  assert.ok(!FP.isNonItemRow('', '5.00', ''));
});

// forms/app.js updateFromPages, extracted from source (the file needs a DOM).
const src = readFileSync(new URL('../forms/app.js', import.meta.url), 'utf8');
const start = src.indexOf('function updateFromPages(d) {');
const end = src.indexOf('\nlet nextFile', start);
assert.ok(start > 0 && end > start, 'updateFromPages found');
const updateFromPages = new Function('CKFormPages', src.slice(start, end) + '\nreturn updateFromPages;')(FP);
const draft = (kind, result) => ({
  kind, items: [['', 1, '']], removed: new Set(), dirty: new Set(), details: [], tax: '', shipping: 0,
  files: [{ id: 1, units: [{ result }] }]
});

test('reimbursement: OCR replaces the default empty row, no stray blank row', () => {
  const d = draft('reimbursement', LIVE);
  updateFromPages(d);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0][0], 'LumaBooth for Apple (per device)');
});

test('PRF: blank, payment and summary rows dropped; default row replaced', () => {
  const d = draft('prf', { vendor_name: 'LumaBooth', line_items: [
    { description: 'LumaBooth for Apple (per device)', qty: 1, unit_price: 18, total: 18 },
    { description: '', qty: 1, unit_price: 0, total: 0 },
    { description: 'Mastercard - 2826', qty: 1, unit_price: 18, total: 18 },
    { description: 'Total', qty: 1, unit_price: 0, total: 18 },
    { description: 'Dec 17, 2026–Jan 17, 2027', qty: 1, unit_price: 0, total: 0 }
  ] });
  updateFromPages(d);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0][0], 'LumaBooth for Apple (per device)');
});

test('no items at all keeps one empty row', () => {
  const d = draft('prf', { line_items: [{ description: '', qty: 1, unit_price: 0, total: 0 }] });
  updateFromPages(d);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0][0], '');
});

test('touched manual rows survive OCR', () => {
  const d = draft('reimbursement', LIVE);
  const m = ['Parking', 1, 3]; m.touched = true;
  d.items = [m];
  updateFromPages(d);
  assert.equal(d.items.length, 2);
});
