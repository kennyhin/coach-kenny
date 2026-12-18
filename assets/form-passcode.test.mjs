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

test('unified output checks the shared gate before building the PDF', () => {
  const js = readFileSync(new URL('../forms/app.js', import.meta.url), 'utf8');
  assert.match(js, /await window\.FormPasscode\.checkPasscode\(val\)/);
  assert.match(js, /if \(!required\) return download\(\);/);
  assert.match(js, /await FormdeskPdf\.buildPdfBytes/);
});
