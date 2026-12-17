import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import './form-passcode.js';

const { checkPasscode, fallbackHash } = globalThis.FormPasscode;

test('only the trimmed passcode unlocks output', async () => {
  assert.equal(await checkPasscode('0000'), false);
  assert.equal(await checkPasscode([' ', '1', '2', '3', '5', ' '].join('')), true);
});

test('fallback matches Web Crypto across SHA-256 block boundaries', async () => {
  for (const text of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'é'.repeat(200)]) {
    const bytes = new TextEncoder().encode(text);
    const digest = await webcrypto.subtle.digest('SHA-256', bytes);
    assert.equal(fallbackHash(bytes), Buffer.from(digest).toString('hex'));
  }
});

test('both reimbursement output buttons call gated actions', () => {
  const html = readFileSync(new URL('../reimbursement.html', import.meta.url), 'utf8');
  for (const action of ['generatePDF', 'sendToAD']) {
    assert.ok(html.includes('onclick="app.' + action + '()"'));
    assert.ok(html.includes(action + ': withPasscode(' + action + ')'));
  }
});
