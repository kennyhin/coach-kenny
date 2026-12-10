import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

for (const f of ['reimbursement.html', 'receipt.html']) {
  test(`${f}: no Tesseract fallback is wired in`, () => {
    const h = read(f);
    assert.equal(/tesseract\.js/.test(h), false, 'tesseract script tag');
    assert.equal(/ocr:\s*typeof Tesseract/.test(h), false, 'ocr option');
    assert.equal(/tesseractPage/.test(h), false, 'tesseractPage');
  });
  test(`${f}: a failed read shows the manual-entry message`, () => {
    const h = read(f);
    assert.ok(h.includes("Couldn't read this receipt automatically, please enter the items by hand or try again later."));
  });
  test(`${f}: a read where nothing succeeded does not clear existing rows`, () => {
    const h = read(f);
    assert.ok(/if \((entries\.length|anyRead)\)/.test(h));
  });
}
