/*
 * Busy button: a plain circular spinner for buttons that do network work.
 *
 *   ckBusyButton.set(btn, true, 'Sending…');  // spinner + label, disabled, aria-busy
 *   ckBusyButton.set(btn, false);             // original label back, enabled
 *
 * Load as a classic <script> (works from ES module pages too, via globalThis).
 * The spinner is a CSS border ring, aria-hidden, and stops spinning under
 * prefers-reduced-motion. The button keeps its width while busy so it does not
 * jump, and keeps whatever min-height its own CSS gives it.
 */
(function (root) {
  var STYLE_ID = 'ck-busy-style';
  var CSS =
    '.ck-busy-inner{display:inline-flex;align-items:center;justify-content:center;gap:.5em;vertical-align:middle}' +
    '.ck-spinner{display:inline-block;flex:none;box-sizing:border-box;width:1em;height:1em;' +
    'border:2px solid currentColor;border-right-color:transparent;border-radius:50%;' +
    'animation:ck-spin .7s linear infinite}' +
    '@keyframes ck-spin{to{transform:rotate(360deg)}}' +
    '@media (prefers-reduced-motion: reduce){.ck-spinner{animation:none;border-right-color:currentColor;opacity:.55}}' +
    'button[aria-busy="true"]{cursor:progress}';

  function injectStyle(doc) {
    if (!doc || !doc.head || doc.getElementById(STYLE_ID)) return;
    var style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.appendChild(style);
  }

  function set(btn, busy, label) {
    if (!btn) return;
    var doc = btn.ownerDocument || root.document;
    var state = btn.__ckBusy;
    if (busy) {
      injectStyle(doc);
      if (!state) {
        state = btn.__ckBusy = {
          html: btn.innerHTML,
          minWidth: btn.style.minWidth,
        };
        var w = btn.offsetWidth;
        if (w) btn.style.minWidth = w + 'px';
      }
      var inner = doc.createElement('span');
      inner.className = 'ck-busy-inner';
      var spin = doc.createElement('span');
      spin.className = 'ck-spinner';
      spin.setAttribute('aria-hidden', 'true');
      var text = doc.createElement('span');
      text.textContent = label || btn.textContent || '';
      inner.appendChild(spin);
      inner.appendChild(text);
      btn.innerHTML = '';
      btn.appendChild(inner);
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      return;
    }
    if (state) {
      btn.innerHTML = state.html;
      btn.style.minWidth = state.minWidth;
      btn.__ckBusy = null;
    }
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
  }

  function isBusy(btn) {
    return !!(btn && btn.__ckBusy);
  }

  root.ckBusyButton = { set: set, isBusy: isBusy };
})(typeof globalThis !== 'undefined' ? globalThis : window);
