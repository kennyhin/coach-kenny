import assert from 'node:assert/strict';
import test from 'node:test';

// Tiny fake DOM: just enough for busy-button.js.
function fakeNode(tag) {
  const node = {
    tagName: tag, children: [], attrs: {}, style: {}, className: '', id: '',
    _text: '', _html: '',
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; },
    set textContent(v) { this._text = String(v); this.children = []; },
    get innerHTML() { return this.children.length ? '[nodes]' : this._html || this._text; },
    set innerHTML(v) { this._html = String(v); this._text = String(v); this.children = []; },
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
  };
  return node;
}
const head = fakeNode('head');
globalThis.document = {
  head,
  createElement: fakeNode,
  getElementById: (id) => head.children.find((c) => c.id === id) || null,
};

await import('./busy-button.js');
const { set, isBusy } = globalThis.ckBusyButton;

function makeButton(label) {
  const btn = fakeNode('button');
  btn.innerHTML = label;
  btn.disabled = false;
  btn.offsetWidth = 180;
  btn.ownerDocument = globalThis.document;
  return btn;
}

test('busy state shows an aria-hidden spinner, disables, and sets aria-busy', () => {
  const btn = makeButton('Send Message');
  set(btn, true, 'Sending…');
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute('aria-busy'), 'true');
  assert.equal(isBusy(btn), true);
  const [inner] = btn.children;
  const [spinner, text] = inner.children;
  assert.equal(spinner.className, 'ck-spinner');
  assert.equal(spinner.getAttribute('aria-hidden'), 'true');
  assert.equal(text.textContent, 'Sending…');
  assert.equal(btn.style.minWidth, '180px', 'width is held so the button does not jump');
});

test('reset restores the original label and enables the button', () => {
  const btn = makeButton('Send Message');
  set(btn, true, 'Sending…');
  set(btn, false);
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('aria-busy'), null);
  assert.equal(btn.innerHTML, 'Send Message');
  assert.equal(btn.style.minWidth, undefined);
  assert.equal(isBusy(btn), false);
});

test('setting busy twice still restores the first label', () => {
  const btn = makeButton('Next');
  set(btn, true, 'Reading…');
  set(btn, true, 'Reading…');
  set(btn, false);
  assert.equal(btn.innerHTML, 'Next');
});

test('reset on an idle button just makes sure it is enabled', () => {
  const btn = makeButton('Continue');
  btn.disabled = true;
  set(btn, false);
  assert.equal(btn.disabled, false);
  assert.equal(btn.innerHTML, 'Continue');
});

test('styles are injected once and honor reduced motion', () => {
  const styles = head.children.filter((c) => c.id === 'ck-busy-style');
  assert.equal(styles.length, 1);
  assert.match(styles[0].textContent, /prefers-reduced-motion: reduce\)\{\.ck-spinner\{animation:none/);
});
