import assert from 'node:assert/strict';
import test from 'node:test';

// form-pages.js is a classic browser script (UMD). The package is
// "type": "module", so importing it runs it as ESM and it attaches to globalThis.
await import('./form-pages.js');
const F = globalThis.CKFormPages;

const sum = (arr) => arr.reduce((a, b) => a + b, 0);

function prfItems(n, price = '1.00') {
  return Array.from({ length: n }, (_, i) => ({ desc: 'Item ' + (i + 1), price, qty: '1', total: price }));
}
function rrItems(n, amount = '2.50') {
  return Array.from({ length: n }, (_, i) => ({ desc: 'Thing ' + (i + 1), qty: '1', amount }));
}

// Fake font metrics: every character is 5pt wide at size 10.
const measure = (s, size) => String(s).length * size * 0.5;

test('loads as a browser global with the expected API', () => {
  assert.equal(typeof F, 'object');
  for (const fn of ['cleanItems', 'lineTotalCents', 'formatCents', 'planPrfPages', 'planRrPages',
    'fitText', 'wrapText', 'addFiles', 'removeFileAt', 'summarizeFiles', 'mergeExtractions']) {
    assert.equal(typeof F[fn], 'function', fn);
  }
});

test('an order over $200 is not capped and totals exactly', () => {
  const items = [
    { desc: 'Soccer balls size 4', price: '24.99', qty: '4' },   // 99.96
    { desc: 'Cones (set of 50)', price: '18.49', qty: '1' },     // 18.49
    { desc: 'Pinnies', price: '3.25', qty: '12' },               // 39.00
    { desc: 'Whistles', price: '2.99', qty: '3' },               // 8.97
    { desc: 'Ball pump', price: '12.50', qty: '1' },             // 12.50
    { desc: 'Agility ladder', price: '19.95', qty: '1' },        // 19.95
    { desc: 'First aid kit', price: '14.60', qty: '1' },         // 14.60
  ];
  const plan = F.planPrfPages(items, '');
  assert.equal(plan.pages.length, 1);
  assert.equal(plan.subtotalCents, 21347);
  assert.equal(plan.grandTotalCents, 21347);
  assert.equal(F.formatCents(plan.grandTotalCents), '213.47');
  assert.equal(plan.pages[0].rows.length, 7);
});

test('61 PRF items span 6 pages of 12 and page subtotals add up', () => {
  const items = Array.from({ length: 61 }, (_, i) => ({ desc: 'Item ' + i, price: (i + 0.37).toFixed(2), qty: String((i % 3) + 1) }));
  const expected = sum(items.map((it) => Math.round(parseFloat(it.price) * 100) * Number(it.qty)));
  const plan = F.planPrfPages(items, '15.00');
  assert.equal(plan.pages.length, 6);
  assert.deepEqual(plan.pages.map((p) => p.rows.length), [12, 12, 12, 12, 12, 1]);
  assert.equal(plan.subtotalCents, expected);
  assert.equal(sum(plan.pages.map((p) => p.pageSubtotalCents)), plan.subtotalCents);
  const last = plan.pages[plan.pages.length - 1];
  assert.equal(last.isLast, true);
  assert.equal(last.runningSubtotalCents, plan.subtotalCents);
  assert.equal(plan.grandTotalCents, expected + 1500);
  plan.pages.forEach((p, i) => {
    assert.equal(p.index, i);
    assert.equal(p.number, i + 1);
    assert.equal(p.count, 6);
    assert.equal(p.isLast, i === 5);
  });
  // Running subtotal grows page by page.
  let running = 0;
  plan.pages.forEach((p) => { running += p.pageSubtotalCents; assert.equal(p.runningSubtotalCents, running); });
  // Every item appears exactly once, in order.
  assert.deepEqual(plan.pages.flatMap((p) => p.rows.map((r) => r.item.desc)), items.map((it) => it.desc));
});

test('12 items fit on one PRF sheet, 13 need two', () => {
  assert.equal(F.planPrfPages(prfItems(12), '').pages.length, 1);
  const two = F.planPrfPages(prfItems(13), '');
  assert.equal(two.pages.length, 2);
  assert.equal(two.pages[0].rows.length, 12);
  assert.equal(two.pages[1].rows.length, 1);
  assert.equal(two.subtotalCents, 1300);
});

test('zero items still plan one page', () => {
  const prf = F.planPrfPages([], '');
  assert.equal(prf.pages.length, 1);
  assert.equal(prf.pages[0].isLast, true);
  assert.equal(prf.grandTotalCents, 0);
  const rr = F.planRrPages(undefined, '');
  assert.equal(rr.pages.length, 1);
  assert.equal(rr.reimbursableCents, 0);
});

test('empty rows are ignored and do not use up slots', () => {
  const items = [
    { desc: '', price: '', qty: '1', total: '' },
    { desc: 'Real item', price: '5.00', qty: '2', total: '10.00' },
    { desc: '   ', price: '', qty: '', total: '' },
    {},
    { desc: '', price: '3.00', qty: '1' }, // money but no description: kept
  ];
  const clean = F.cleanItems(items);
  assert.equal(clean.length, 2);
  const plan = F.planPrfPages([...prfItems(12), ...items], '');
  assert.equal(plan.pages.length, 2);
  assert.equal(plan.pages[1].rows.length, 2);
  assert.equal(F.cleanItems([{ desc: '', qty: '1', amount: '' }]).length, 0);
});

test('shipping is added to the grand total', () => {
  const plan = F.planPrfPages(prfItems(3, '10.00'), '$7.95');
  assert.equal(plan.subtotalCents, 3000);
  assert.equal(plan.shippingCents, 795);
  assert.equal(plan.grandTotalCents, 3795);
  assert.equal(F.planPrfPages(prfItems(1), 'abc').shippingCents, 0);
});

test('cents rounding never drifts', () => {
  assert.equal(F.lineTotalCents({ price: '19.99', qty: '3' }, 'purchase'), 5997);
  assert.equal(F.lineTotalCents({ price: '0.10', qty: '1' }, 'purchase') +
    F.lineTotalCents({ price: '0.20', qty: '1' }, 'purchase'), 30);
  const plan = F.planPrfPages([{ desc: 'a', price: '0.1', qty: '1' }, { desc: 'b', price: '0.2', qty: '1' }], '');
  assert.equal(plan.subtotalCents, 30);
  assert.equal(F.formatCents(plan.subtotalCents), '0.30');
  // 1000 x $0.01 and 100 x $1.11
  assert.equal(F.planPrfPages(Array.from({ length: 1000 }, () => ({ desc: 'x', price: '0.01', qty: '1' })), '').subtotalCents, 1000);
  assert.equal(F.planPrfPages(Array.from({ length: 100 }, () => ({ desc: 'x', price: '1.11', qty: '1' })), '').subtotalCents, 11100);
  // Price missing: fall back to the row total.
  assert.equal(F.lineTotalCents({ total: '12.34' }, 'purchase'), 1234);
  // Missing qty counts as 1, as in the UI.
  assert.equal(F.lineTotalCents({ price: '4.50' }, 'purchase'), 450);
  // Nothing to price.
  assert.equal(F.lineTotalCents({ desc: 'note only' }, 'purchase'), null);
  // RR uses the amount column as the line total.
  assert.equal(F.lineTotalCents({ amount: '1,234.56', qty: '3' }, 'reimbursement'), 123456);
  assert.equal(F.rateCents(1000, '3'), 333);
  assert.equal(F.formatCents(5), '0.05');
  assert.equal(F.formatCents(-150), '-1.50');
  assert.equal(F.formatDollars(21347), '$213.47');
  assert.equal(F.toCents('1.005'), 101);
});

test('RR boundaries: 10 rows fit, 11 and 25 continue', () => {
  assert.equal(F.planRrPages(rrItems(10), '').pages.length, 1);
  const eleven = F.planRrPages(rrItems(11), '');
  assert.deepEqual(eleven.pages.map((p) => p.rows.length), [10, 1]);
  const many = F.planRrPages(rrItems(25), '');
  assert.deepEqual(many.pages.map((p) => p.rows.length), [10, 10, 5]);
  assert.equal(many.subtotalCents, 6250);
  assert.equal(sum(many.pages.map((p) => p.pageSubtotalCents)), 6250);
  assert.equal(many.pages[2].runningSubtotalCents, 6250);
});

test('RR tax is deducted once and never below zero', () => {
  const plan = F.planRrPages(rrItems(25), '3.10');
  assert.equal(plan.taxCents, 310);
  assert.equal(plan.reimbursableCents, 6250 - 310);
  // Page subtotals are pre-tax; tax only comes off the final total.
  assert.equal(sum(plan.pages.map((p) => p.pageSubtotalCents)), 6250);
  assert.equal(F.planRrPages(rrItems(1, '2.00'), '5.00').reimbursableCents, 0);
  assert.equal(F.planRrPages(rrItems(2, '2.00'), '-5').taxCents, 0);
  assert.equal(F.planRrPages(rrItems(2, '2.00'), '').reimbursableCents, 400);
});

test('fitText shrinks, then wraps, and never drops characters', () => {
  const short = F.fitText('Cones', measure, 100);
  assert.deepEqual(short, { size: 8, lines: ['Cones'] });

  // 26 chars: 104pt at size 8, fits at 7.5.
  const shrink = F.fitText('abcdefghijklmnopqrstuvwxyz', measure, 100);
  assert.equal(shrink.lines.length, 1);
  assert.ok(shrink.size < 8 && shrink.size >= 6);

  const long = 'Franklin Sports Competition Soccer Ball Official Size 4 Youth Training Pack of Twelve with Pump';
  const fit = F.fitText(long, measure, 120);
  assert.equal(fit.lines.join(''), long);
  assert.ok(fit.lines.length >= 2);
  fit.lines.forEach((l) => assert.ok(measure(l.trimEnd(), fit.size) <= 120, l));

  const noSpaces = 'X'.repeat(300);
  const fit2 = F.fitText(noSpaces, measure, 50);
  assert.equal(fit2.lines.join(''), noSpaces);

  for (let n = 1; n < 200; n += 7) {
    const text = Array.from({ length: n }, (_, i) => 'w' + i).join(' ');
    const r = F.fitText(text, measure, 80);
    assert.equal(r.lines.join(''), text);
  }
  assert.deepEqual(F.fitText('', measure, 100).lines, []);
});

test('pdfSafeText keeps text drawable with standard fonts', () => {
  assert.equal(F.pdfSafeText('Kid’s “ball” – red'), 'Kid\'s "ball" - red');
  assert.equal(F.pdfSafeText('café'), 'café');
  assert.equal(F.pdfSafeText('ball ⚽'), 'ball ?');
  assert.equal(F.pdfSafeText(null), '');
});

test('pageLabel only appears for multi-page forms', () => {
  assert.equal(F.pageLabel(1, 1), '');
  assert.equal(F.pageLabel(2, 3), 'Page 2 of 3');
});

const file = (name, size = 100, lastModified = 1, type = 'image/jpeg') => ({ name, size, lastModified, type });

test('addFiles accumulates in order and skips exact duplicates', () => {
  const a = file('a.jpg'), b = file('b.jpg'), c = file('c.pdf', 300, 1, 'application/pdf');
  let list = F.addFiles([], [a]);
  list = F.addFiles(list, { length: 2, 0: b, 1: c }); // FileList-like
  assert.deepEqual(list.map((f) => f.name), ['a.jpg', 'b.jpg', 'c.pdf']);
  // same name+size+lastModified is a duplicate, even as a different object
  const again = F.addFiles(list, [file('a.jpg'), b]);
  assert.equal(again.length, 3);
  // same name but different size is a different file
  assert.equal(F.addFiles(list, [file('a.jpg', 101)]).length, 4);
  // duplicates within one batch
  assert.equal(F.addFiles([], [a, file('a.jpg')]).length, 1);
  // inputs are not mutated
  const before = list.slice();
  F.addFiles(list, [file('d.jpg')]);
  assert.deepEqual(list, before);
  assert.deepEqual(F.addFiles(null, null), []);
});

test('removeFileAt removes one file and keeps the order', () => {
  const list = [file('1.jpg'), file('2.jpg'), file('3.jpg')];
  assert.deepEqual(F.removeFileAt(list, 1).map((f) => f.name), ['1.jpg', '3.jpg']);
  assert.deepEqual(F.removeFileAt(list, 0).map((f) => f.name), ['2.jpg', '3.jpg']);
  assert.equal(F.removeFileAt(list, 9).length, 3);
  assert.equal(list.length, 3);
  // removed file can be added back
  assert.deepEqual(F.addFiles(F.removeFileAt(list, 0), [list[0]]).map((f) => f.name), ['2.jpg', '3.jpg', '1.jpg']);
});

test('three-file lists: summary, kinds and first image', () => {
  const list = F.addFiles([], [file('invoice.pdf', 9, 1, 'application/pdf'), file('photo.HEIC', 5, 2, ''), file('order.png', 7, 3, 'image/png')]);
  assert.equal(list.length, 3);
  assert.equal(F.summarizeFiles(list), '3 files attached');
  assert.equal(F.summarizeFiles(list, 'receipt'), '3 receipt files attached');
  assert.equal(F.summarizeFiles(list.slice(0, 1)), '1 file attached');
  assert.equal(F.summarizeFiles([]), 'No files attached');
  assert.equal(F.isPdfFile(list[0]), true);
  assert.equal(F.isImageFile(list[0]), false);
  assert.equal(F.isImageFile(list[1]), true);
  assert.equal(F.isHeicFile(list[1]), true);
  assert.equal(F.firstImageIndex(list), 1);
  assert.equal(F.firstImageIndex([list[0]]), -1);
  assert.equal(F.formatFileSize(2048), '2 KB');
});

test('mergeExtractions combines several files in order', () => {
  const merged = F.mergeExtractions([
    { vendor: '', date: '', items: [{ desc: 'a' }] },
    { vendor: 'BSN Sports', date: '2026-12-01', items: [{ desc: 'b' }, { desc: 'c' }], tax: '1.10', total: '20.00' },
    null,
    { vendor: 'Amazon', date: '2026-12-02', items: [{ desc: 'd' }], tax: '0.20', total: '5.05' },
  ]);
  assert.equal(merged.vendor, 'BSN Sports');
  assert.equal(merged.date, '2026-12-01');
  assert.deepEqual(merged.items.map((i) => i.desc), ['a', 'b', 'c', 'd']);
  assert.equal(merged.tax, '1.30');
  assert.equal(merged.total, '25.05');
  assert.deepEqual(merged.vendors, ['BSN Sports', 'Amazon']);
  assert.equal(F.mergeExtractions([]).tax, '');
});
