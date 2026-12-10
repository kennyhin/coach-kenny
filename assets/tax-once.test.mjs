import assert from 'node:assert/strict';
import test from 'node:test';

// Classic browser scripts (UMD): importing them attaches to globalThis.
await import('./form-pages.js');
await import('./page-reader.js');
const PR = globalThis.CKPageReader;
const FP = globalThis.CKFormPages;

// A fake "pass" as readAllPages returns it: pages in upload order, each with
// the unit it came from. files: [{ name, pages: [extraction, ...] }]
function fakePass(files) {
  const pages = [];
  files.forEach((f, fi) => {
    f.pages.forEach((value, p) => {
      pages.push({
        ok: true, value, error: '', attempts: 1,
        unit: { fileIndex: fi, fileName: f.name, pageNumber: p + 1, key: `${f.name}|1|1#p${p + 1}` }
      });
    });
  });
  return { pages, failed: [], stopped: false };
}
const merge = (files) => PR.mergePassByFile(fakePass(files), FP.mergeExtractionsByFile);
const page = (tax, items = [], total = '') => ({ vendor: 'V', items, tax, total });

test('1) one 3-page PDF with the same tax on every page counts it once', () => {
  const m = merge([{ name: 'invoice.pdf', pages: [page('4.10'), page('4.10'), page('4.10')] }]);
  assert.equal(m.tax, '4.10');
  // the old merge is what produced the bug
  assert.equal(PR.mergePass(fakePass([{ name: 'invoice.pdf', pages: [page('4.10'), page('4.10'), page('4.10')] }]), FP.mergeExtractions).tax, '12.30');
});

test('2) tax only on the last page', () => {
  assert.equal(merge([{ name: 'a.pdf', pages: [page(''), page('0.00'), page('4.10')] }]).tax, '4.10');
});

test('3) different taxes within one file: last page that shows one wins', () => {
  assert.equal(merge([{ name: 'a.pdf', pages: [page('1.00'), page(''), page('4.10')] }]).tax, '4.10');
  assert.equal(merge([{ name: 'a.pdf', pages: [page('1.00'), page(''), page('0.00')] }]).tax, '1.00');
  assert.equal(merge([{ name: 'a.pdf', pages: [page('4.10'), page('1.00')] }]).tax, '1.00');
});

test('4) two separate receipt files add up', () => {
  assert.equal(merge([{ name: 'a.jpg', pages: [page('4.10')] }, { name: 'b.jpg', pages: [page('1.00')] }]).tax, '5.10');
});

test('5) mixed: 3-page PDF + single receipt (+ file with no tax)', () => {
  const files = [
    { name: 'invoice.pdf', pages: [page('4.10'), page('4.10'), page('4.10')] },
    { name: 'receipt.jpg', pages: [page('1.00')] }
  ];
  assert.equal(merge(files).tax, '5.10');
  files.push({ name: 'no-tax.jpg', pages: [page('')] });
  const m = merge(files);
  assert.equal(m.tax, '5.10');
  assert.equal(m.receipts.length, 3);
  assert.deepEqual(m.receipts.map((r) => r.taxCents), [410, 100, null]);
});

test('no tax anywhere -> empty tax', () => {
  assert.equal(merge([{ name: 'a.pdf', pages: [page(''), page('')] }]).tax, '');
});

test('6) items from all pages concatenated in order, no duplicates', () => {
  const it = (d, a) => ({ desc: d, qty: '1', amount: a });
  const m = merge([
    { name: 'a.pdf', pages: [page('', [it('a1', '1.00'), it('a2', '2.00')]), page('', [it('a3', '3.00')])] },
    { name: 'b.jpg', pages: [page('', [it('b1', '4.00')])] }
  ]);
  assert.deepEqual(m.items.map((i) => i.desc), ['a1', 'a2', 'a3', 'b1']);
  assert.equal(m.receipts[0].itemsCents, 600);
  assert.equal(m.receipts[1].itemsCents, 400);
});

test('7) printed-total mismatch detection', () => {
  const it = (a) => ({ desc: 'x', qty: '1', amount: a });
  // items 100 + tax 4.10 = 104.10 printed: matches
  let m = merge([{ name: 'ok.pdf', pages: [page('', [it('60.00')]), page('4.10', [it('40.00')], '104.10')] }]);
  assert.equal(m.receipts[0].mismatch, false);
  assert.deepEqual(FP.totalMismatchWarnings(m.receipts), []);
  // printed total equals items (tax included in prices) or items - tax: matches
  m = merge([{ name: 'a.jpg', pages: [page('4.10', [it('100.00')], '100.00')] }]);
  assert.equal(m.receipts[0].mismatch, false);
  m = merge([{ name: 'a.jpg', pages: [page('4.10', [it('100.00')], '95.90')] }]);
  assert.equal(m.receipts[0].mismatch, false);
  // 1 cent tolerance
  m = merge([{ name: 'a.jpg', pages: [page('', [it('100.00')], '100.01')] }]);
  assert.equal(m.receipts[0].mismatch, false);
  // mismatch
  m = merge([{ name: 'invoice.pdf', pages: [page('', [it('1000.00'), it('725.00')], '219.00')] }]);
  assert.equal(m.receipts[0].mismatch, true);
  assert.deepEqual(FP.totalMismatchWarnings(m.receipts),
    ['Check: invoice.pdf prints a total of $219.00, but its items add up to $1,725.00.']);
  // no printed total: no warning
  m = merge([{ name: 'a.jpg', pages: [page('4.10', [it('100.00')], '')] }]);
  assert.equal(m.receipts[0].mismatch, false);
  // per file: one bad file among good ones
  m = merge([
    { name: 'good.jpg', pages: [page('1.00', [it('10.00')], '11.00')] },
    { name: 'bad.jpg', pages: [page('', [it('10.00')], '50.00')] }
  ]);
  assert.deepEqual(m.receipts.map((r) => r.mismatch), [false, true]);
  assert.equal(FP.totalMismatchWarnings(m.receipts).length, 1);
});

test('8) printed total on every page of one file is counted once', () => {
  const it = (a) => ({ desc: 'x', qty: '1', amount: a });
  const m = merge([
    { name: 'inv.pdf', pages: [page('4.10', [it('50.00')], '104.10'), page('4.10', [it('50.00')], '104.10'), page('4.10', [], '104.10')] },
    { name: 'r.jpg', pages: [page('1.00', [it('9.00')], '10.00')] }
  ]);
  assert.equal(m.total, '114.10');
  // Both files print total = items + tax, so their amounts are pre-tax: the
  // tax shown (4.10 once + 1.00) is NOT deducted (it used to be: 5.10).
  assert.equal(m.taxPrinted, '5.10');
  assert.equal(m.tax, '');
  assert.deepEqual(m.receipts.map((r) => r.taxMode), ['pre-tax', 'pre-tax']);
  assert.equal(m.receipts[0].printedTotalCents, 10410);
  assert.equal(m.receipts[0].mismatch, false);
  // different totals per page: last one shown wins
  const m2 = merge([{ name: 'inv.pdf', pages: [page('', [], '10.00'), page('', [], ''), page('', [], '20.00')] }]);
  assert.equal(m2.total, '20.00');
});

test('mergePassByFile tags pages and skips failed ones; key fallback without fileIndex', () => {
  const pass = fakePass([{ name: 'a.pdf', pages: [page('1.00'), page('1.00')] }]);
  pass.pages.push({ ok: false, value: null, unit: { fileIndex: 1, fileName: 'b.jpg', pageNumber: 1 } });
  const entries = PR.mergePassByFile(pass);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => [e.fileIndex, e.pageNumber, e.fileName]), [[0, 1, 'a.pdf'], [0, 2, 'a.pdf']]);
  // no fileIndex: grouped by the unit key before "#p"
  pass.pages.forEach((p) => { if (p.unit) delete p.unit.fileIndex; });
  assert.equal(PR.mergePassByFile(pass, FP.mergeExtractionsByFile).tax, '1.00');
  // plain extractions (old style) are separate receipts
  assert.equal(FP.mergeExtractionsByFile([page('1.00'), page('2.00')]).tax, '3.00');
});
