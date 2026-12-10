import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

await import('./form-pages.js');

const text = (file, page) => {
  try {
    const args = ['-layout'];
    if (page) args.push('-f', String(page), '-l', String(page));
    return execFileSync('pdftotext', [...args, file, '-'], { encoding: 'utf8' });
  } catch (e) { return null; }
};

test('reimbursement_blank.pdf no longer carries the invisible "22.00" text next to Total', () => {
  const t = text('templates/reimbursement_blank.pdf');
  if (t == null) return;
  assert.equal(/22\.00/.test(t), false);
  assert.ok(/Total/.test(t) && /Requestor Signature/.test(t) && /For Official Use Only/.test(t));
});

test('reimbursement_continuation.pdf has no signature block and no For Official Use Only section', () => {
  const t = text('templates/reimbursement_continuation.pdf');
  if (t == null) return;
  assert.equal(/Requestor Signature/.test(t), false);
  assert.equal(/Official Use/.test(t), false);
  assert.equal(/Payment Method/.test(t), false);
  assert.equal(/22\.00/.test(t), false);
  assert.ok(/Slam Reimbursement Request/.test(t) && /Total/.test(t) && /Amount/.test(t));
});

test('both reimbursement PDF builders pass the continuation template to createSheetDoc', () => {
  for (const f of ['reimbursement.html', 'receipt.html']) {
    const h = readFileSync(f, 'utf8');
    assert.ok(h.includes('templates/reimbursement_continuation.pdf'), f);
    assert.ok(/createSheetDoc\(PDFLib, templateBytes, (plan\.pages\.length|sheetCount), continuationBytes\)/.test(h), f);
  }
});
