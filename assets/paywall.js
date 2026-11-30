/**
 * Specials rotation paywall (client-side only).
 *
 * Shared by specialist-rotation-board.html and rotations.html.
 * This is a courtesy lock: the code lives in this public file and can be
 * bypassed. That is expected for a GitHub Pages site with no server.
 *
 * HOW TO EDIT
 *  - Turn the paywall on or off: set PAYWALL_ENABLED to true or false.
 *  - Change the front-office code: edit UNLOCK_CODE below.
 *    Changing the code automatically relocks browsers unlocked with the old one.
 */
(function () {
  // ---------------------------------------------------------------------------
  // Front-office settings — edit these two lines.
  // ---------------------------------------------------------------------------
  const PAYWALL_ENABLED = true;
  const UNLOCK_CODE = "SLAM-OFFICE-26";
  // ---------------------------------------------------------------------------

  const STORAGE_KEY = "specialsPaywallUnlocked";
  const LOCK_CLASS = "specials-paywall-locked";
  const OVERLAY_ID = "specials-paywall";
  const STYLE_ID = "specials-paywall-lock-css";
  const EXACT_MESSAGE =
    "Your free trial is over. Please subscribe for $5 a month to the athletic program to continue using this website. Pay at the front office.";

  const SLAM_MARK =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 200' fill='none'%3E%3Cpath fill='%23FFFFFF' d='M 44 25.5 H 156 A 18.5 18.5 0 0 1 174.5 44 V 156 A 18.5 18.5 0 0 1 156 174.5 H 44 A 18.5 18.5 0 0 1 25.5 156 V 44 A 18.5 18.5 0 0 1 44 25.5 Z'/%3E%3Cpath fill='%23EE2526' fill-rule='evenodd' d='M 44 0 H 156 A 44 44 0 0 1 200 44 V 156 A 44 44 0 0 1 156 200 H 44 A 44 44 0 0 1 0 156 V 44 A 44 44 0 0 1 44 0 Z M 44 25.5 H 156 A 18.5 18.5 0 0 1 174.5 44 V 156 A 18.5 18.5 0 0 1 156 174.5 H 44 A 18.5 18.5 0 0 1 25.5 156 V 44 A 18.5 18.5 0 0 1 44 25.5 Z'/%3E%3Cpath fill='%230A2B4D' fill-rule='evenodd' d='M 34.5 164.5 L 89 33.5 L 111 33.5 L 165.5 164.5 L 138.423 164.5 L 128.068 139.61 L 71.932 139.61 L 61.577 164.5 Z M 81.085 117.61 L 118.915 117.61 L 100 72.144 Z'/%3E%3C/svg%3E";

  const unlockCallbacks = [];

  function codeVersion(code) {
    // FNV-1a so a new UNLOCK_CODE produces a new stored value and relocks.
    var hash = 2166136261;
    for (var i = 0; i < code.length; i++) {
      hash ^= code.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return "v" + (hash >>> 0).toString(16);
  }

  var currentVersion = codeVersion(UNLOCK_CODE);

  function readUnlock() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return null;
    }
  }

  function writeUnlock(version) {
    try {
      window.localStorage.setItem(STORAGE_KEY, version);
      return true;
    } catch (err) {
      return false;
    }
  }

  function isUnlocked() {
    return readUnlock() === currentVersion;
  }

  function shouldBlock() {
    return PAYWALL_ENABLED === true && !isUnlocked();
  }

  window.SpecialsPaywall = {
    shouldBlock: shouldBlock,
    onUnlock: function (cb) {
      if (typeof cb === "function") unlockCallbacks.push(cb);
    }
  };

  if (!shouldBlock()) {
    return;
  }

  // Cover the page immediately, before the rest of the document paints.
  injectLockCss();
  document.documentElement.classList.add(LOCK_CLASS);
  ensureFonts();

  if (!mountOverlay()) {
    var observer = new MutationObserver(function () {
      if (mountOverlay()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function injectLockCss() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      "html." + LOCK_CLASS + ",",
      "html." + LOCK_CLASS + " body {",
      "  overflow: hidden !important;",
      "  height: 100% !important;",
      "  overscroll-behavior: none !important;",
      "}",
      "html." + LOCK_CLASS + " { background: #0a2b4d !important; }",
      "html." + LOCK_CLASS + "::before {",
      "  content: '';",
      "  position: fixed;",
      "  inset: 0;",
      "  z-index: 2147483646;",
      "  background: #0a2b4d;",
      "  pointer-events: none;",
      "}",
      "html." + LOCK_CLASS + " body > *:not(#" + OVERLAY_ID + ") {",
      "  visibility: hidden !important;",
      "  pointer-events: none !important;",
      "}"
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureFonts() {
    if (document.querySelector("link[data-specials-paywall-fonts]")) return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.setAttribute("data-specials-paywall-fonts", "1");
    link.href =
      "https://fonts.googleapis.com/css2?family=Montserrat:wght@600;700;800&family=Open+Sans:wght@400;600;700&display=swap";
    (document.head || document.documentElement).appendChild(link);
  }

  function mountOverlay() {
    if (!document.body) return false;
    if (document.getElementById(OVERLAY_ID)) return true;

    var overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "specials-paywall-title");
    overlay.setAttribute("aria-describedby", "specials-paywall-message");

    overlay.innerHTML =
      '<div class="specials-paywall-card">' +
      '  <div class="specials-paywall-brand">' +
      '    <img src="' + SLAM_MARK + '" width="32" height="32" alt="">' +
      '    <span><span class="name">Rotation Board</span><span class="sub">Specials</span></span>' +
      "  </div>" +
      '  <h1 id="specials-paywall-title" class="specials-paywall-title">Subscription required</h1>' +
      '  <p id="specials-paywall-message" class="specials-paywall-message"></p>' +
      '  <form class="specials-paywall-form" action="#" method="post" autocomplete="off">' +
      '    <label for="specials-paywall-code">Front office unlock code</label>' +
      '    <div class="specials-paywall-row">' +
      '      <input id="specials-paywall-code" name="unlock-code" type="text" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">' +
      '      <button type="submit">Unlock</button>' +
      "    </div>" +
      '    <p class="specials-paywall-error" role="alert" aria-live="assertive" hidden></p>' +
      "  </form>" +
      "</div>";

    overlay.querySelector("#specials-paywall-message").textContent = EXACT_MESSAGE;

    var cardCss = document.createElement("style");
    cardCss.textContent = overlayCss();
    overlay.appendChild(cardCss);

    document.body.insertBefore(overlay, document.body.firstChild);
    setBackgroundInert(true);

    var form = overlay.querySelector("form");
    var input = overlay.querySelector("#specials-paywall-code");
    var button = overlay.querySelector("button[type='submit']");
    var errorEl = overlay.querySelector(".specials-paywall-error");
    var retryUntil = 0;

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      event.stopPropagation();

      var now = Date.now();
      if (now < retryUntil) return;

      var attempt = (input.value || "").trim();
      if (attempt === UNLOCK_CODE) {
        writeUnlock(currentVersion);
        unlock(overlay);
        return;
      }

      retryUntil = now + 800;
      button.disabled = true;
      errorEl.hidden = false;
      errorEl.textContent = "That code didn't work. Please check with the front office.";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      input.select();
      window.setTimeout(function () {
        button.disabled = false;
      }, 800);
    });

    overlay.addEventListener("keydown", function (event) {
      if (event.key === "Escape" || event.key === "Esc") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key !== "Tab") return;
      var focusable = overlay.querySelectorAll(
        "button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])"
      );
      if (!focusable.length) return;
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    // Backdrop clicks do nothing. There is no close control.
    overlay.addEventListener("click", function (event) {
      event.stopPropagation();
    });

    overlay.tabIndex = -1;
    try {
      overlay.focus({ preventScroll: true });
    } catch (err) {
      overlay.focus();
    }

    return true;
  }

  function unlock(overlay) {
    setBackgroundInert(false);
    document.documentElement.classList.remove(LOCK_CLASS);
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    var lockCss = document.getElementById(STYLE_ID);
    if (lockCss && lockCss.parentNode) lockCss.parentNode.removeChild(lockCss);
    for (var i = 0; i < unlockCallbacks.length; i++) {
      try {
        unlockCallbacks[i]();
      } catch (err) {}
    }
  }

  function setBackgroundInert(locked) {
    var children = document.body.children;
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (node.id === OVERLAY_ID) continue;
      if (locked) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
        try {
          node.inert = true;
        } catch (err) {}
      } else {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
        try {
          node.inert = false;
        } catch (err) {}
      }
    }
  }

  function overlayCss() {
    return [
      "#" + OVERLAY_ID + " {",
      "  position: fixed;",
      "  inset: 0;",
      "  z-index: 2147483647;",
      "  display: flex;",
      "  align-items: center;",
      "  justify-content: center;",
      "  padding: 20px;",
      "  padding-bottom: max(20px, env(safe-area-inset-bottom, 0px));",
      "  box-sizing: border-box;",
      "  background: #0a2b4d;",
      "  overflow: auto;",
      "  -webkit-overflow-scrolling: touch;",
      "  font-family: 'Open Sans', Arial, sans-serif;",
      "  color: #231f20;",
      "  -webkit-font-smoothing: antialiased;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-card {",
      "  width: 100%;",
      "  max-width: 440px;",
      "  background: #fff;",
      "  border: 1px solid #d9d4ce;",
      "  border-radius: 12px;",
      "  padding: 24px 20px 22px;",
      "  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.28);",
      "  box-sizing: border-box;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-brand {",
      "  display: flex;",
      "  align-items: center;",
      "  gap: 10px;",
      "  margin: 0 0 20px;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-brand img {",
      "  width: 32px;",
      "  height: 32px;",
      "  border-radius: 8px;",
      "  flex: none;",
      "  background: #fff;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-brand .name {",
      "  display: block;",
      "  font: 800 14px/1.15 Montserrat, Arial, sans-serif;",
      "  color: #0a2b4d;",
      "  letter-spacing: -0.02em;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-brand .sub {",
      "  display: block;",
      "  font: 600 10px/1.2 'Open Sans', Arial, sans-serif;",
      "  letter-spacing: 0.14em;",
      "  text-transform: uppercase;",
      "  color: #7a7576;",
      "  margin-top: 1px;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-title {",
      "  margin: 0 0 12px;",
      "  font: 800 26px/1.15 Montserrat, Arial, sans-serif;",
      "  letter-spacing: -0.02em;",
      "  color: #0a2b4d;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-message {",
      "  margin: 0 0 22px;",
      "  font: 400 16px/1.5 'Open Sans', Arial, sans-serif;",
      "  color: #4b4647;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form label {",
      "  display: block;",
      "  margin: 0 0 8px;",
      "  font: 700 14px/1.3 'Open Sans', Arial, sans-serif;",
      "  color: #231f20;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-row {",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 8px;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form input[type='text'] {",
      "  width: 100%;",
      "  min-height: 44px;",
      "  box-sizing: border-box;",
      "  padding: 0 12px;",
      "  border-radius: 12px;",
      "  border: 1px solid #d9d4ce;",
      "  background: #fff;",
      "  color: #231f20;",
      "  font: 600 16px/1.3 'Open Sans', Arial, sans-serif;",
      "  outline: none;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form input[type='text']:focus {",
      "  outline: 2px solid #0a2b4d;",
      "  outline-offset: 2px;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form input[aria-invalid='true'] {",
      "  border-color: #ee2526;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form button[type='submit'] {",
      "  min-height: 44px;",
      "  min-width: 44px;",
      "  padding: 0 18px;",
      "  border: 0;",
      "  border-radius: 12px;",
      "  background: #0a2b4d;",
      "  color: #fff;",
      "  font: 700 14px/1 'Open Sans', Arial, sans-serif;",
      "  cursor: pointer;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form button[type='submit']:hover {",
      "  background: #0d3660;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form button[type='submit']:focus-visible {",
      "  outline: 2px solid #0a2b4d;",
      "  outline-offset: 2px;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-form button[type='submit']:disabled {",
      "  opacity: 0.65;",
      "  cursor: wait;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-error {",
      "  margin: 12px 0 0;",
      "  min-height: 20px;",
      "  font: 700 14px/1.4 'Open Sans', Arial, sans-serif;",
      "  color: #b41617;",
      "}",
      "#" + OVERLAY_ID + " .specials-paywall-error[hidden] { display: none; }",
      "@media (min-width: 640px) {",
      "  #" + OVERLAY_ID + " .specials-paywall-card {",
      "    max-width: 520px;",
      "    padding: 32px 36px 28px;",
      "  }",
      "  #" + OVERLAY_ID + " .specials-paywall-title { font-size: 30px; }",
      "  #" + OVERLAY_ID + " .specials-paywall-row {",
      "    flex-direction: row;",
      "    align-items: stretch;",
      "  }",
      "  #" + OVERLAY_ID + " .specials-paywall-form input[type='text'] { flex: 1; }",
      "  #" + OVERLAY_ID + " .specials-paywall-form button[type='submit'] { flex: 0 0 auto; }",
      "}"
    ].join("\n");
  }
})();
