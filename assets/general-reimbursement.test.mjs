import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import './form-pages.js';

const html = readFileSync(new URL('../reimbursement.html', import.meta.url), 'utf8');

test('reimbursement leaves Account Name / Event open for handwriting', () => {
  assert.doesNotMatch(html, /sport team|rr-sport|buildSportTeam|enter your sport/i);
  assert.doesNotMatch(html, /\(\s*246\s*,\s*647\b/);
});

test('ten reimbursement rows fit before the final signature sheet', () => {
  const items = Array.from({ length: 11 }, () => ({ desc: 'Supplies' }));
  const { pages } = globalThis.CKFormPages.planRrPages(items);
  assert.deepEqual(pages.map(page => page.rows.length), [10, 1]);
  assert.equal(html.match(/var RR_Y = \[([^\]]+)\]/)[1].split(',').length, 10);
  assert.match(html, /if \(sheet\.isLast\) \{\s*if \(sigImg\) page\.drawImage\(sigImg/);
});
