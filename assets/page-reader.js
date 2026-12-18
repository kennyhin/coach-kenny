/*
 * Page reader: turns uploaded files into pages and reads every page, shared
 * by the Purchase Request (receipt.html) and Reimbursement
 * (reimbursement.html) generators.
 *
 *   CKPageReader.expandFilesToPages(files, deps)   -> Promise<units[]>
 *   CKPageReader.readAllPages(units, readOne, opts) -> Promise<pass>
 *   CKPageReader.retryFailedPages(pass, readOne, opts)
 *   CKPageReader.makePageReader({ api, fromApi, ocr })  -> readOne(unit)
 *   CKPageReader.mergePass(pass, mergeFn)
 *   CKPageReader.mergePassByFile(pass, mergeFn)   (pages tagged with their file)
 *   CKPageReader.formatProgress(progress) -> "Reading page 5 of 15"
 *   CKPageReader.browserDeps(opts) / mountStatus(box) (browser only)
 *
 * There is no page limit anywhere: a 40-page PDF gives 40 units. PDF pages
 * are rendered lazily (only when a unit's getBlob() is called, i.e. when the
 * page is about to be read), so at most `concurrency` page images exist at
 * once. Results always come back in upload order (file order, then page
 * order), however the reads finish.
 *
 * The planning / pool / formatting code is pure and dependency-injected so it
 * runs under node:test. Load as a classic <script> (window.CKPageReader).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CKPageReader = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var PDFJS_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  var HEIC2ANY_SRC = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
  var EXTRACT_URL = 'https://prf-app.vercel.app/api/extract-reimbursement';
  var MAX_DIM = 1800;            // longest side of a page image, px
  var MAX_PIXELS = 12000000;     // iOS Safari refuses canvases much bigger than ~16.7M px
  var JPEG_QUALITY = 0.85;
  // Tall phone screenshots (height / width > TALL_RATIO) are NOT shrunk to
  // MAX_DIM on their long side (a 1170x3987 screenshot would become ~530px
  // wide and unreadable): width is kept <= TALL_MAX_WIDTH and the image is
  // read in vertical tiles about TILE_RATIO x the width tall.
  var TALL_RATIO = 2.2;
  var TALL_MAX_WIDTH = 1400;
  var TILE_RATIO = 1.5;
  var TILE_MAX_RATIO = 1.6;

  // ── File type checks (same rules as CKFormPages) ─────────────────────────
  function isPdfFile(f) {
    if (!f) return false;
    return f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  }
  function isHeicFile(f) {
    if (!f) return false;
    return /heic|heif/i.test(f.type || '') || /\.(heic|heif)$/i.test(f.name || '');
  }
  function fileKey(f) {
    if (!f) return '';
    return [f.name || '', f.size == null ? '' : f.size, f.lastModified == null ? '' : f.lastModified].join('|');
  }
  function errMsg(e) {
    return (e && e.message) || String(e || 'Unknown error');
  }

  // Scale for drawing a w x h image so the longest side is <= maxDim and the
  // pixel count is <= maxPixels. Never scales up past maxDim; PDF pages (in
  // points, ~612x792) are scaled UP to maxDim so small print stays readable.
  function computeRenderScale(w, h, maxDim, maxPixels, allowUpscale) {
    maxDim = maxDim || MAX_DIM;
    maxPixels = maxPixels || MAX_PIXELS;
    if (!(w > 0) || !(h > 0)) return 1;
    var s = maxDim / Math.max(w, h);
    if (!allowUpscale) s = Math.min(1, s);
    var px = w * h * s * s;
    if (px > maxPixels) s = s * Math.sqrt(maxPixels / px);
    // Rounding the canvas size up must not break the limits.
    while (s > 0 && (Math.ceil(w * s) * Math.ceil(h * s) > maxPixels || Math.ceil(Math.max(w, h) * s) > maxDim)) s *= 0.999;
    return s;
  }

  function isTall(w, h) {
    return w > 0 && h > 0 && h / w > TALL_RATIO;
  }

  // Scale for an uploaded image: tall screenshots keep width <= 1400 (and
  // the pixel cap); everything else as before (longest side <= MAX_DIM).
  function computeImageScale(w, h) {
    if (!isTall(w, h)) return computeRenderScale(w, h, MAX_DIM, MAX_PIXELS, false);
    var s = Math.min(1, TALL_MAX_WIDTH / w);
    if (w * h * s * s > MAX_PIXELS) s = s * Math.sqrt(MAX_PIXELS / (w * h * s * s));
    while (s > 0 && (Math.ceil(w * s) * Math.ceil(h * s) > MAX_PIXELS || Math.ceil(w * s) > TALL_MAX_WIDTH)) s *= 0.999;
    return s;
  }

  // Plan vertical tiles for a tall image: [{ top, bottom }] (bottom
  // exclusive) that cover 0..height with no gap and no overlap. Tiles are
  // about TILE_RATIO x width tall (never more than TILE_MAX_RATIO x width);
  // each cut is the blank row (blankRowFn(y) -> true when row y is one
  // colour) nearest the target cut, searched +/-25% of a tile, so no text
  // line is split. No blank row in reach: cut at the target.
  function planTiles(width, height, blankRowFn, opts) {
    opts = opts || {};
    var W = Math.max(1, Math.round(width)), H = Math.max(1, Math.round(height));
    var target = Math.max(1, Math.round(W * (opts.tileRatio || TILE_RATIO)));
    var maxTile = Math.max(target, Math.round(W * (opts.maxRatio || TILE_MAX_RATIO)));
    if (H <= maxTile) return [{ top: 0, bottom: H }];
    var n = Math.ceil(H / target);
    var tiles = [], top = 0;
    for (var k = 1; k < n; k++) {
      var left = n - k + 1;                       // tiles still to make, this one included
      var size = (H - top) / left;
      var ideal = Math.round(top + size);
      var win = Math.round(size * 0.25);
      var lo = Math.max(top + 1, ideal - win, H - (n - k) * maxTile);
      var hi = Math.min(H - 1, ideal + win, top + maxTile);
      var cut = -1;
      if (blankRowFn && lo <= hi) {
        for (var d = 0; cut < 0 && (ideal - d >= lo || ideal + d <= hi); d++) {
          if (ideal - d >= lo && ideal - d <= hi && blankRowFn(ideal - d)) cut = ideal - d;
          else if (d && ideal + d >= lo && ideal + d <= hi && blankRowFn(ideal + d)) cut = ideal + d;
        }
      }
      if (cut < 0) cut = Math.min(Math.max(ideal, lo), Math.max(lo, hi));
      tiles.push({ top: top, bottom: cut });
      top = cut;
    }
    tiles.push({ top: top, bottom: H });
    return tiles;
  }

  // Merge the extractions of one image's tiles (top to bottom) into one:
  // vendor / date from the first tile that has them, items concatenated,
  // tax / total / total_before_tax from the last tile that shows them,
  // is_order_summary if any tile has it. Adjustments are concatenated; when
  // a tile shows the order summary, only the summary tiles' adjustments are
  // kept (the same discount is also printed under its item).
  function mergeTileExtractions(parts) {
    var list = (parts || []).filter(Boolean);
    if (list.length === 1) return list[0];
    var out = { vendor: '', date: '', items: [], adjustments: [], tax: '', tax_line: '', total: '', total_before_tax: '', is_order_summary: false };
    var anySummary = list.some(function (r) { return r.is_order_summary === true || r.is_order_summary === 'true'; });
    list.forEach(function (r) {
      if (!out.vendor && r.vendor) out.vendor = r.vendor;
      if (!out.date && r.date) out.date = r.date;
      if (!out.source && r.source) out.source = r.source;
      (r.items || []).forEach(function (it, ii) {
        if (!it) return;
        var prev = out.items[out.items.length - 1];
        var seam = ii === 0 && prev && out.items.length > 0 && out.__seam;
        if (seam && isBlankStr(prev.amount) && isBlankStr(prev.unit_price) && !isBlankStr(prev.desc)) {
          // A tile cut fell between an item's name and its qty / price lines:
          // the next tile starts with the price-only tail. Join them.
          if (isBlankStr(it.desc) && !isBlankStr(it.amount || it.unit_price)) {
            prev.qty = it.qty; prev.amount = it.amount; prev.unit_price = it.unit_price;
            return;
          }
        }
        out.items.push(it);
      });
      out.__seam = true;
      var summary = r.is_order_summary === true || r.is_order_summary === 'true';
      if (summary) out.is_order_summary = true;
      if (!anySummary || summary) (r.adjustments || []).forEach(function (a) { if (a) out.adjustments.push(a); });
      if (!isBlankStr(r.tax)) { out.tax = r.tax; out.tax_line = r.tax_line || ''; }
      if (!isBlankStr(r.total)) out.total = r.total;
      if (!isBlankStr(r.total_before_tax)) out.total_before_tax = r.total_before_tax;
    });
    delete out.__seam;
    return out;
  }
  function isBlankStr(v) {
    return v == null || String(v).trim() === '';
  }

  // ── 1. Files -> page units ───────────────────────────────────────────────
  // deps:
  //   openPdf(file) -> Promise<{ numPages, renderPage(n) -> Promise<Blob>, destroy?() }>
  //   convertHeic(file) -> Promise<Blob(JPEG)>
  //   prepareImage(blob) -> Promise<Blob(JPEG)>   (optional; downscale)
  // Each unit: { index, key, file, fileIndex, fileName, kind, pageNumber,
  //   pageCount, label, error?, getBlob() }. A PDF that cannot be opened
  //   becomes one unit with `error` set, so it is reported like any failed page.
  async function expandFilesToPages(files, deps) {
    deps = deps || {};
    var list = Array.prototype.slice.call(files || []);
    var units = [];
    var docs = [];
    function push(u) {
      u.index = units.length;
      units.push(u);
    }
    for (var fi = 0; fi < list.length; fi++) {
      var file = list[fi];
      if (!file) continue;
      var name = file.name || ('File ' + (fi + 1));
      var base = { file: file, fileIndex: fi, fileName: name };
      if (isPdfFile(file)) {
        var doc = null, openErr = null;
        try {
          if (!deps.openPdf) throw new Error('PDF reader unavailable');
          doc = await deps.openPdf(file);
          if (!doc || !(doc.numPages > 0)) throw new Error('PDF has no pages');
        } catch (e) { openErr = e; }
        if (openErr) {
          push(assign({}, base, {
            kind: 'pdf', pageNumber: 1, pageCount: 1, key: fileKey(file) + '#p1',
            label: name, error: errMsg(openErr),
            getBlob: rejecter(openErr)
          }));
          continue;
        }
        docs.push(doc);
        for (var p = 1; p <= doc.numPages; p++) {
          push(assign({}, base, {
            kind: 'pdf', pageNumber: p, pageCount: doc.numPages,
            key: fileKey(file) + '#p' + p,
            label: doc.numPages > 1 ? name + ' p' + p : name,
            getBlob: pdfPageGetter(doc, p)
          }));
        }
      } else {
        var heic = isHeicFile(file);
        push(assign({}, base, {
          kind: heic ? 'heic' : 'image', pageNumber: 1, pageCount: 1,
          key: fileKey(file) + '#p1', label: name,
          getBlob: imageGetter(file, heic, deps)
        }));
      }
    }
    // Lets the caller free parsed PDFs once the pages are no longer needed.
    Object.defineProperty(units, 'release', {
      enumerable: false,
      value: function () {
        docs.forEach(function (d) { try { if (d.destroy) d.destroy(); } catch (e) { /* already gone */ } });
        docs = [];
      }
    });
    return units;
  }

  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k];
    }
    return target;
  }
  function rejecter(err) {
    return function () { return Promise.reject(err); };
  }
  function pdfPageGetter(doc, n) {
    return function () { return Promise.resolve().then(function () { return doc.renderPage(n); }); };
  }
  // HEIC: convert with heic2any first; if that fails (e.g. Safari, which can
  // decode HEIC itself) fall back to the browser decoding the original.
  // Other images: the browser decodes them; if it can't, try heic2any in case
  // it is an iPhone photo with the wrong extension.
  function imageGetter(file, heic, deps) {
    var prep = deps.prepareImage || function (b) { return Promise.resolve(b); };
    return async function () {
      if (heic) {
        var jpeg = null;
        try { if (deps.convertHeic) jpeg = await deps.convertHeic(file); } catch (e) { jpeg = null; }
        return prep(jpeg || file);
      }
      try {
        return await prep(file);
      } catch (nativeErr) {
        if (!deps.convertHeic) throw nativeErr;
        var conv;
        try { conv = await deps.convertHeic(file); } catch (e2) { throw nativeErr; }
        return prep(conv);
      }
    };
  }

  // ── 2. Read every page (bounded concurrency, ordered results) ────────────
  // readOne(unit) -> Promise<value>. opts: { concurrency=3, retries=1,
  //   onProgress({ done, inFlight, total, label, index, failed }),
  //   shouldStop() -> true to stop starting new pages }.
  // Resolves { pages: [{ unit, ok, value, error, attempts }] (input order),
  //   failed: [{ index, label, error }], stopped }.
  function readAllPages(units, readOne, opts) {
    opts = opts || {};
    var list = Array.prototype.slice.call(units || []);
    var total = list.length;
    var concurrency = Math.max(1, Math.floor(opts.concurrency || 3));
    var retries = Math.max(0, opts.retries == null ? 1 : Math.floor(opts.retries));
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : function () { return false; };
    var pages = new Array(total);
    var next = 0, done = 0, inFlight = 0, failedCount = 0, stopped = false;

    function report(label, index) {
      if (!onProgress) return;
      try {
        onProgress({ done: done, inFlight: inFlight, total: total, label: label || '', index: index, failed: failedCount });
      } catch (e) { /* a UI error must not stop the reading */ }
    }

    async function attempt(unit) {
      var tries = 0, lastErr = null;
      while (tries <= retries) {
        tries++;
        try {
          if (unit && unit.error) throw new Error(unit.error);
          var value = await readOne(unit);
          return { unit: unit, ok: true, value: value, error: '', attempts: tries };
        } catch (e) {
          lastErr = e;
          if (unit && unit.error) break;   // unopenable file: retrying now won't help
          if (shouldStop()) break;
        }
      }
      return { unit: unit, ok: false, value: null, error: errMsg(lastErr), attempts: tries };
    }

    async function worker() {
      while (next < total) {
        if (shouldStop()) { stopped = true; return; }
        var i = next++;
        var unit = list[i];
        inFlight++;
        report(unit && unit.label, i);
        var res = await attempt(unit);
        pages[i] = res;
        inFlight--;
        done++;
        if (!res.ok) failedCount++;
        report(unit && unit.label, i);
      }
    }

    var workers = [];
    for (var w = 0; w < Math.min(concurrency, total); w++) workers.push(worker());
    return Promise.all(workers).then(function () {
      if (shouldStop() && done < total) stopped = true;
      return finishPass(pages, list, stopped);
    });
  }

  function finishPass(pages, list, stopped) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      out.push(pages[i] || { unit: list[i], ok: false, value: null, error: 'Not read', attempts: 0, skipped: true });
    }
    return {
      pages: out,
      failed: failedOf(out),
      stopped: !!stopped
    };
  }

  function failedOf(pages) {
    var failed = [];
    pages.forEach(function (p, i) {
      if (!p.ok) failed.push({ index: i, label: (p.unit && p.unit.label) || ('Page ' + (i + 1)), error: p.error });
    });
    return failed;
  }

  // Re-read only the pages that failed and put the new results back in their
  // original slots. Pages that succeeded are untouched (never read twice).
  async function retryFailedPages(pass, readOne, opts) {
    var pages = (pass && pass.pages) || [];
    var idx = [];
    pages.forEach(function (p, i) { if (!p.ok) idx.push(i); });
    if (!idx.length) return { pages: pages.slice(), failed: [], stopped: false };
    var again = await readAllPages(idx.map(function (i) { return pages[i].unit; }), readOne, opts);
    var merged = pages.slice();
    idx.forEach(function (orig, j) {
      var r = again.pages[j];
      if (r && (r.ok || !r.skipped)) merged[orig] = r;
    });
    return { pages: merged, failed: failedOf(merged), stopped: again.stopped };
  }

  // Merge the successful pages, in page order, with e.g. CKFormPages.mergeExtractions.
  function mergePass(pass, mergeFn) {
    var values = ((pass && pass.pages) || []).filter(function (p) { return p.ok && p.value; })
      .map(function (p) { return p.value; });
    return mergeFn ? mergeFn(values) : values;
  }

  // Like mergePass, but each successful page keeps which uploaded file it
  // came from: [{ value, fileIndex, fileKey, fileName, pageNumber }] in page
  // order (e.g. for CKFormPages.mergeExtractionsByFile).
  function mergePassByFile(pass, mergeFn) {
    var entries = ((pass && pass.pages) || []).filter(function (p) { return p.ok && p.value; })
      .map(function (p) {
        var u = p.unit || {};
        var key = u.key ? String(u.key).replace(/#p\d+$/, '') : '';
        return {
          value: p.value,
          fileIndex: u.fileIndex != null ? u.fileIndex : null,
          fileKey: key,
          fileName: u.fileName || '',
          pageNumber: u.pageNumber || 1
        };
      });
    return mergeFn ? mergeFn(entries) : entries;
  }

  // ── Per-page reading: API first, Tesseract fallback ──────────────────────
  // makePageReader({
  //   api(blob, unit)     -> Promise<data | null>  (throw / null = failed)
  //   fromApi(data, unit) -> extraction            (page-specific clean-up)
  //   ocr(blob, unit)     -> Promise<extraction | null>  (Tesseract)
  //   cache: { get(key), set(key, value) }        (optional)
  //   tile(blob, unit)    -> Promise<Blob[] | null> (optional; tall images)
  // }) -> readOne(unit) -> Promise<extraction>; throws when nothing worked.
  // A tall image is still ONE unit: tile() splits it, each tile is its own
  // API request (in order) and the tile extractions are merged
  // (mergeTileExtractions). A failing tile fails the API read of the unit.
  // The rendered page image is dropped as soon as the page has been read.
  function makePageReader(cfg) {
    cfg = cfg || {};
    var fromApi = cfg.fromApi || normalizeApiData;
    return async function readOne(unit) {
      var cache = cfg.cache;
      if (cache && unit && unit.key) {
        var hit = cache.get(unit.key);
        if (hit) return hit;
      }
      var blob = await unit.getBlob();
      var result = null, apiErr = null;
      var tiles = null;
      if (cfg.tile && cfg.api && unit && unit.kind !== 'pdf') {
        try { tiles = await cfg.tile(blob, unit); } catch (e) { tiles = null; }
      }
      if (cfg.api) {
        try {
          if (tiles && tiles.length > 1) {
            var parts = [];
            for (var ti = 0; ti < tiles.length; ti++) {
              var tdata = await cfg.api(tiles[ti], unit, { tile: ti + 1, tileCount: tiles.length });
              tiles[ti] = null;
              if (hasContent(tdata)) {
                var part = fromApi(tdata, unit);
                if (part) parts.push(part);
              }
            }
            if (parts.length) result = mergeTileExtractions(parts);
          } else {
            var data = await cfg.api(blob, unit);
            if (hasContent(data)) result = fromApi(data, unit);
          }
          if (result) result.source = result.source || 'api';
        } catch (e) { apiErr = e; result = null; }
        tiles = null;
      }
      // No text-recognition (Tesseract) fallback: when the AI reader fails
      // (low credit, non-2xx, timeout, network) the page is reported as failed
      // and the coach enters the items by hand. A fallback used to invent rows
      // from order totals, subtotals and shipping lines.
      blob = null;
      if (!result) {
        throw new Error(errMsg(apiErr || 'Nothing could be read from this page'));
      }
      if (cache && unit && unit.key) cache.set(unit.key, result);
      return result;
    };
  }

  // Wrap an async fn so calls run one at a time (Tesseract is heavy on phones).
  function oneAtATime(fn) {
    var chain = Promise.resolve();
    return function () {
      var self = this, args = arguments;
      var run = chain.then(function () { return fn.apply(self, args); });
      chain = run.then(function () {}, function () {});
      return run;
    };
  }

  // Cache adaptor over a plain object: { 'fileKey#p3': extraction }.
  function objectCache(obj) {
    return {
      get: function (k) { return Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : undefined; },
      set: function (k, v) { obj[k] = v; }
    };
  }

  // Forget every cached page of one file (after it is removed).
  function forgetFile(obj, file) {
    var prefix = fileKey(file) + '#';
    Object.keys(obj || {}).forEach(function (k) { if (k.indexOf(prefix) === 0) delete obj[k]; });
  }

  // An API reply "has content" when it has at least one item, a vendor or a total.
  function hasContent(data) {
    if (!data || typeof data !== 'object' || data.error) return false;
    if (Array.isArray(data.items) && data.items.length) return true;
    if (Array.isArray(data.adjustments) && data.adjustments.length) return true;
    return !!(data.vendor || data.total);
  }

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (v == null) return null;
    var s = String(v).replace(/[$,\s]/g, '');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }
  function money(n) {
    return n == null ? '' : (Math.round(n * 100) / 100).toFixed(2);
  }

  // Unit price for an API item: unit_price when the API gives it, otherwise
  // amount / qty. Kept to cents when that is exact, else up to 4 decimals so
  // price x qty still equals the amount on the PDF.
  function unitPriceOf(item) {
    var up = num(item && item.unit_price);
    if (up != null) return money(up);
    var amount = num(item && item.amount);
    if (amount == null) return '';
    var qty = num(item && item.qty);
    if (qty == null || qty <= 0) qty = 1;
    var p = amount / qty;
    var cents = Math.round(p * 100) / 100;
    if (Math.round(cents * qty * 100) === Math.round(amount * 100)) return cents.toFixed(2);
    return String(Number(p.toFixed(4)));
  }

  function qtyString(q) {
    var n = num(q);
    if (n == null || n <= 0) return '1';
    return String(Number(n.toFixed(4)));
  }

  // { desc, qty, amount, unit_price? } -> PRF row { desc, price, qty }
  function toPrfItems(items) {
    return (items || []).filter(Boolean).map(function (it) {
      return { desc: String(it.desc || '').trim(), price: unitPriceOf(it), qty: qtyString(it.qty) };
    });
  }

  // "2 of: Cones" -> "Cones" (Amazon; the quantity is in qty).
  function stripQtyPrefix(desc) {
    return String(desc == null ? '' : desc).replace(/^\s*\d+\s*of\s*:\s*/i, '').trim();
  }

  // Line total in cents from unit price x qty (no float drift).
  function lineFromUnit(up, qty) {
    var q = num(qty);
    if (q == null || q <= 0) q = 1;
    var c = Number((up * q * 100).toFixed(6));
    return (c < 0 ? -Math.round(-c) : Math.round(c)) / 100;
  }

  var ADJ_KINDS = { discount: 1, shipping: 1, fee: 1, other: 1 };
  function normalizeAdjustments(list) {
    return (Array.isArray(list) ? list : []).filter(Boolean).map(function (a) {
      var kind = String(a.kind || '').toLowerCase();
      return {
        desc: String(a.desc || '').trim(),
        amount: money(num(a.amount)),
        kind: ADJ_KINDS[kind] ? kind : 'other'
      };
    }).filter(function (a) { return a.amount !== ''; });
  }

  function moneyString(v) {
    if (v == null) return '';
    var n = num(v);
    return n == null ? String(v).trim() : money(n);
  }

  // "114-9833586-7633064" printed on the page, else ''.
  function orderNumberString(v) {
    var m = String(v == null ? '' : v).match(/\b\d{3}-\d{7}-\d{7}\b/);
    return m ? m[0] : '';
  }

  // Default API -> extraction clean-up (amount stays the line total; when
  // only unit_price + qty are printed, amount = unit_price x qty).
  function normalizeApiData(data) {
    var items = (Array.isArray(data.items) ? data.items : []).filter(Boolean).map(function (it) {
      var m = String(it.desc == null ? '' : it.desc).match(/^\s*(\d+)\s*of\s*:/i);
      var rawQty = it.qty == null || String(it.qty).trim() === '' ? (m ? m[1] : it.qty) : it.qty;
      var out = { desc: stripQtyPrefix(it.desc), qty: qtyString(rawQty), amount: money(num(it.amount)) };
      var up = num(it.unit_price);
      if (up != null) {
        out.unit_price = money(up);
        if (out.amount === '') out.amount = money(lineFromUnit(up, rawQty));
      }
      if (m) out.of_qty = m[1];          // printed "N of:" (not a page-break fragment)
      if (it.continues_previous === true || it.continues_previous === 'true') out.continues_previous = true;
      return out;
    });
    return {
      vendor: String(data.vendor || '').trim(),
      date: data.date || '',
      items: items,
      adjustments: normalizeAdjustments(data.adjustments),
      is_order_summary: data.is_order_summary === true || data.is_order_summary === 'true',
      tax: data.tax == null ? '' : String(data.tax),
      tax_line: data.tax_line == null ? '' : String(data.tax_line),
      total: data.total == null ? '' : String(data.total),
      total_before_tax: moneyString(data.total_before_tax),
      order_number: orderNumberString(data.order_number)
    };
  }

  // ── Progress text ────────────────────────────────────────────────────────
  // "Reading page 5 of 15" while reading (5 = the page now being worked on),
  // "Read 15 pages" once finished.
  function formatProgress(p) {
    p = p || {};
    var total = p.total || 0;
    var done = p.done || 0;
    if (!total) return 'Reading…';
    if (done >= total && !p.inFlight) return 'Read ' + plural(total, 'page');
    var current = Math.min(total, done + 1);
    return 'Reading page ' + current + ' of ' + total;
  }

  function progressPercent(p) {
    p = p || {};
    if (!p.total) return 0;
    // Half credit for pages in flight so the bar moves while the first ones read.
    var v = ((p.done || 0) + 0.5 * (p.inFlight || 0)) / p.total;
    return Math.max(0, Math.min(100, Math.round(v * 100)));
  }

  function plural(n, word) {
    return n + ' ' + (n === 1 ? word : word + 's');
  }

  // "Read 15 pages - 60 items" (+ " - 2 pages could not be read")
  function formatSummary(pass, itemCount) {
    var pages = (pass && pass.pages) || [];
    var failed = (pass && pass.failed) || [];
    var s = 'Read ' + plural(pages.length - failed.length, 'page') + ' - ' + plural(itemCount || 0, 'item');
    if (failed.length) s += ' - ' + plural(failed.length, 'page') + " couldn't be read";
    return s;
  }

  // ── Browser helpers ──────────────────────────────────────────────────────
  var scriptPromises = {};
  function loadScriptOnce(src, globalName) {
    if (globalName && typeof window[globalName] !== 'undefined') return Promise.resolve(window[globalName]);
    if (scriptPromises[src]) return scriptPromises[src];
    scriptPromises[src] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = function () { resolve(globalName ? window[globalName] : true); };
      s.onerror = function () { delete scriptPromises[src]; reject(new Error('Could not load ' + src.split('/').pop())); };
      document.head.appendChild(s);
    });
    return scriptPromises[src];
  }

  function loadPdfJs() {
    return loadScriptOnce(PDFJS_BASE + 'pdf.min.js', 'pdfjsLib').then(function (lib) {
      if (!lib || !lib.getDocument) throw new Error('PDF reader unavailable');
      lib.GlobalWorkerOptions.workerSrc = PDFJS_BASE + 'pdf.worker.min.js';
      return lib;
    });
  }

  function canvasToJpeg(canvas, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        // Free the backing store right away (matters on iOS).
        canvas.width = 0; canvas.height = 0;
        if (blob) resolve(blob); else reject(new Error('Could not make a page image'));
      }, 'image/jpeg', quality || JPEG_QUALITY);
    });
  }

  function whiteCanvas(w, h) {
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(w));
    canvas.height = Math.max(1, Math.ceil(h));
    var ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not prepare page image');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return { canvas: canvas, ctx: ctx };
  }

  async function openPdf(file) {
    var lib = await loadPdfJs();
    var data = new Uint8Array(await file.arrayBuffer());
    var doc = await lib.getDocument({ data: data }).promise;
    return {
      numPages: doc.numPages,
      renderPage: async function (n) {
        var page = await doc.getPage(n);
        try {
          var vp1 = page.getViewport({ scale: 1 });
          var scale = computeRenderScale(vp1.width, vp1.height, MAX_DIM, MAX_PIXELS, true);
          var vp = page.getViewport({ scale: scale });
          var c = whiteCanvas(vp.width, vp.height);
          await page.render({ canvasContext: c.ctx, viewport: vp, background: 'rgb(255,255,255)' }).promise;
          return await canvasToJpeg(c.canvas, JPEG_QUALITY);
        } finally {
          try { page.cleanup(); } catch (e) { /* ignore */ }
        }
      },
      destroy: function () { try { doc.destroy(); } catch (e) { /* ignore */ } }
    };
  }

  function prepareImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        URL.revokeObjectURL(url);
        if (!w || !h) { reject(new Error('Image has no size')); return; }
        try {
          var s = computeImageScale(w, h);
          var c = whiteCanvas(w * s, h * s);
          c.ctx.drawImage(img, 0, 0, c.canvas.width, c.canvas.height);
          canvasToJpeg(c.canvas, JPEG_QUALITY).then(resolve, reject);
        } catch (e) { reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Couldn't open this image")); };
      img.src = url;
    });
  }

  // Blank (one-colour) rows of a canvas: true when every pixel of the row
  // is within `tolerance` grey levels of the others (JPEG noise allowed).
  function blankRows(ctx, w, h, tolerance) {
    var tol = tolerance == null ? 24 : tolerance;
    var out = new Uint8Array(h);
    var band = 256;
    for (var y0 = 0; y0 < h; y0 += band) {
      var bh = Math.min(band, h - y0);
      var px = ctx.getImageData(0, y0, w, bh).data;
      for (var r = 0; r < bh; r++) {
        var min = 255, max = 0, base = r * w * 4;
        for (var x = 0; x < w; x++) {
          var i = base + x * 4;
          var g = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
          if (g < min) min = g;
          if (g > max) max = g;
          if (max - min > tol) break;
        }
        out[y0 + r] = max - min <= tol ? 1 : 0;
      }
    }
    return out;
  }

  // Split a tall image (already prepared, width <= 1400) into JPEG tiles,
  // cut at blank rows (planTiles). Resolves null for normal images.
  function tileImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        URL.revokeObjectURL(url);
        if (!isTall(w, h)) { resolve(null); return; }
        try {
          var src = whiteCanvas(w, h);
          src.ctx.drawImage(img, 0, 0, w, h);
          var blank = blankRows(src.ctx, w, h);
          var plan = planTiles(w, h, function (y) { return blank[y] === 1; });
          var jobs = plan.map(function (t) {
            var c = whiteCanvas(w, t.bottom - t.top);
            c.ctx.drawImage(src.canvas, 0, t.top, w, t.bottom - t.top, 0, 0, w, t.bottom - t.top);
            return canvasToJpeg(c.canvas, JPEG_QUALITY);
          });
          Promise.all(jobs).then(function (blobs) {
            src.canvas.width = 0; src.canvas.height = 0;
            resolve(blobs);
          }, reject);
        } catch (e) { reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  async function convertHeic(file) {
    var convert = await loadScriptOnce(HEIC2ANY_SRC, 'heic2any');
    if (typeof convert !== 'function') throw new Error('HEIC converter unavailable');
    var out = await convert({ blob: file, toType: 'image/jpeg', quality: JPEG_QUALITY });
    return Array.isArray(out) ? out[0] : out;
  }

  // POST one page image to the extraction API. Resolves the JSON, or null.
  // opts: { url, timeoutMs, tile, tileCount } (tile = 1-based tile number).
  async function extractViaApi(blob, unit, opts) {
    opts = opts || {};
    var form = new FormData();
    var base = String((unit && unit.fileName) || 'page').replace(/\.[^.]+$/, '');
    var tileTag = opts.tile && opts.tileCount > 1 ? '-t' + opts.tile : '';
    form.append('receipt', blob, base + '-p' + ((unit && unit.pageNumber) || 1) + tileTag + '.jpg');
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || 60000) : null;
    try {
      var resp = await fetch(opts.url || EXTRACT_URL, { method: 'POST', body: form, signal: ctrl ? ctrl.signal : undefined });
      if (!resp.ok) throw new Error('Reader service error ' + resp.status);
      var data = await resp.json();
      if (!data || data.error) return null;
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Run Tesseract on a page image; resolves the recognised text.
  async function tesseractText(blob) {
    if (typeof Tesseract === 'undefined') throw new Error('OCR library did not load');
    var result = await Tesseract.recognize(blob, 'eng');
    return (result && result.data && result.data.text) || '';
  }

  // makePageReader config for the browser (API first, tall images tiled).
  function browserReaderConfig(extra) {
    return assign({
      api: function (blob, unit, tileInfo) { return extractViaApi(blob, unit, tileInfo); },
      tile: tileImage
    }, extra || {});
  }

  async function prepareUpload(file, remaining = 15) {
    var units = await expandFilesToPages([file], browserDeps());
    try {
      if (units.length > remaining) throw new Error('Supporting documents exceed 15 pages.');
      var pages = [];
      for (var unit of units) {
        var blob = await unit.getBlob();
        var tiles = unit.kind === 'pdf' ? null : await tileImage(blob);
        pages.push(...(tiles || [blob]));
        if (pages.length > remaining) throw new Error('Supporting documents exceed 15 pages.');
      }
      return pages;
    } finally { units.release(); }
  }

  function browserDeps() {
    return { openPdf: openPdf, convertHeic: convertHeic, prepareImage: prepareImage };
  }

  // ── Status box UI (phone-first) ──────────────────────────────────────────
  var STYLE_ID = 'ck-page-reader-style';
  var CSS = [
    '.ocr-status.pr-has-body{align-items:flex-start}',
    '.pr-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}',
    '.pr-text{font-weight:600;font-variant-numeric:tabular-nums;line-height:1.35}',
    '.pr-detail{font-size:12px;opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pr-detail:empty{display:none}',
    '.pr-bar{height:8px;border-radius:999px;background:rgba(127,127,127,.25);overflow:hidden}',
    '.pr-bar>span{display:block;height:100%;width:0;border-radius:inherit;background:var(--pr-accent,currentColor);transition:width .25s ease}',
    '.pr-failed{margin:2px 0 0;padding:0 0 0 18px;font-size:12px;line-height:1.5;word-break:break-word}',
    '.pr-retry{align-self:flex-start;min-height:44px;min-width:44px;padding:0 16px;border-radius:10px;font:inherit;font-size:14px;font-weight:700;cursor:pointer;background:transparent;color:inherit;border:1px solid currentColor}',
    '@media (prefers-reduced-motion:reduce){.pr-bar>span{transition:none}}'
  ].join('\n');

  function ensureStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // Wire up an existing #ocr-status box (spinner + #ocr-status-text inside).
  // Returns { running(progress), done(text, failed, onRetry), message(text) }.
  function mountStatus(box) {
    ensureStyles();
    var textEl = box.querySelector('#ocr-status-text') || box.querySelector('.pr-text');
    var body = box.querySelector('.pr-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'pr-body';
      if (textEl && textEl.parentNode === box) box.insertBefore(body, textEl);
      else box.appendChild(body);
      if (!textEl) textEl = document.createElement('span');
      body.appendChild(textEl);
      box.classList.add('pr-has-body');
    }
    textEl.classList.add('pr-text');
    textEl.setAttribute('role', 'status');
    textEl.setAttribute('aria-live', 'polite');
    textEl.setAttribute('aria-atomic', 'true');

    function el(tag, cls) {
      var e = body.querySelector('.' + cls);
      if (!e) { e = document.createElement(tag); e.className = cls; body.appendChild(e); }
      return e;
    }
    var detail = el('div', 'pr-detail');
    var bar = el('div', 'pr-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-label', 'Reading progress');
    var fill = bar.querySelector('span') || bar.appendChild(document.createElement('span'));
    var list = el('ul', 'pr-failed');
    var retry = el('button', 'pr-retry');
    retry.type = 'button';
    retry.textContent = 'Retry failed pages';
    var lastText = '';

    function setText(t) {
      // Only touch the live region when the words change, so screen readers
      // hear "Reading page 5 of 15" once, not on every tick.
      if (t !== lastText) { textEl.textContent = t; lastText = t; }
    }
    function showFailures(failed, onRetry) {
      list.innerHTML = '';
      (failed || []).forEach(function (f) {
        var li = document.createElement('li');
        li.textContent = f.label + (f.error ? ' — ' + f.error : '');
        list.appendChild(li);
      });
      list.style.display = failed && failed.length ? '' : 'none';
      retry.style.display = failed && failed.length && onRetry ? '' : 'none';
      retry.onclick = onRetry ? function () { onRetry(); } : null;
    }
    return {
      running: function (p) {
        setText(formatProgress(p));
        detail.textContent = p && p.label ? p.label : '';
        var pct = progressPercent(p);
        bar.style.display = '';
        fill.style.width = pct + '%';
        bar.setAttribute('aria-valuenow', String(pct));
        showFailures([], null);
      },
      done: function (text, failed, onRetry) {
        setText(text || '');
        detail.textContent = '';
        bar.style.display = 'none';
        showFailures(failed, onRetry);
      },
      message: function (text) {
        setText(text || '');
        detail.textContent = '';
        bar.style.display = 'none';
        showFailures([], null);
      }
    };
  }

  return {
    MAX_DIM: MAX_DIM,
    MAX_PIXELS: MAX_PIXELS,
    TALL_RATIO: TALL_RATIO,
    TALL_MAX_WIDTH: TALL_MAX_WIDTH,
    isTall: isTall,
    computeImageScale: computeImageScale,
    planTiles: planTiles,
    mergeTileExtractions: mergeTileExtractions,
    stripQtyPrefix: stripQtyPrefix,
    EXTRACT_URL: EXTRACT_URL,
    isPdfFile: isPdfFile,
    isHeicFile: isHeicFile,
    computeRenderScale: computeRenderScale,
    expandFilesToPages: expandFilesToPages,
    readAllPages: readAllPages,
    retryFailedPages: retryFailedPages,
    mergePass: mergePass,
    mergePassByFile: mergePassByFile,
    makePageReader: makePageReader,
    oneAtATime: oneAtATime,
    objectCache: objectCache,
    forgetFile: forgetFile,
    fileKey: fileKey,
    hasContent: hasContent,
    normalizeApiData: normalizeApiData,
    unitPriceOf: unitPriceOf,
    toPrfItems: toPrfItems,
    formatProgress: formatProgress,
    progressPercent: progressPercent,
    formatSummary: formatSummary,
    // browser only
    loadScriptOnce: loadScriptOnce,
    loadPdfJs: loadPdfJs,
    openPdf: openPdf,
    prepareImage: prepareImage,
    convertHeic: convertHeic,
    extractViaApi: extractViaApi,
    tileImage: tileImage,
    browserReaderConfig: browserReaderConfig,
    tesseractText: tesseractText,
    prepareUpload: prepareUpload,
    browserDeps: browserDeps,
    mountStatus: mountStatus
  };
});
