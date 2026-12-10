/*
 * Form pages: shared helpers for the Purchase Request (PRF) and
 * Reimbursement (RR) PDF generators in receipt.html and reimbursement.html.
 *
 *   CKFormPages.planPrfPages(items, shipping)   // 12 rows per sheet
 *   CKFormPages.planRrPages(items, tax)         // 10 rows per sheet
 *   CKFormPages.fitText(text, measure, maxWidth)
 *   CKFormPages.addFiles(list, fileList) / removeFileAt(list, i)
 *
 * The official templates have a fixed number of item rows, so long orders
 * continue onto extra copies of the same template sheet. All money math is
 * done in integer cents so totals never drift.
 *
 * Load as a classic <script> (window.CKFormPages) or require() it in Node.
 * The planning / text / file-list helpers are pure. The few PDF helpers at the
 * bottom take PDFLib objects as arguments, so this file has no dependencies.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CKFormPages = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var PRF_ROWS_PER_PAGE = 12;
  var RR_ROWS_PER_PAGE = 10;

  // ── Money ────────────────────────────────────────────────────────────────
  function isBlank(v) {
    return v == null || String(v).trim() === '';
  }

  // "$1,234.50" -> 1234.5 ; blank / junk -> null
  function parseMoney(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (isBlank(v)) return null;
    var s = String(v).replace(/[$,\s]/g, '');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  // Round a dollar-times-100 float to whole cents, ignoring float noise
  // (19.99 * 3 * 100 = 5996.999999999999 -> 5997), half away from zero.
  function roundCents(x) {
    var n = Number(Number(x).toFixed(6));
    if (!isFinite(n)) return 0;
    return n < 0 ? -Math.round(-n) : Math.round(n);
  }

  function toCents(v) {
    var n = parseMoney(v);
    return n == null ? null : roundCents(n * 100);
  }

  // 123456 -> "1234.56", -5 -> "-0.05"
  function formatCents(cents) {
    var c = Math.round(Number(cents) || 0);
    var neg = c < 0;
    if (neg) c = -c;
    var dollars = Math.floor(c / 100);
    var rem = c % 100;
    return (neg ? '-' : '') + dollars + '.' + (rem < 10 ? '0' : '') + rem;
  }

  function formatDollars(cents) {
    var s = formatCents(cents);
    return s.charAt(0) === '-' ? '-$' + s.slice(1) : '$' + s;
  }

  function qtyOf(item) {
    var q = parseMoney(item && item.qty);
    return q == null ? 1 : q;
  }

  // Line total in cents, or null when the row has no amount at all.
  //  PRF: unit price x qty (falls back to item.total when price is missing)
  //  RR:  the amount column is already the line total
  function lineTotalCents(item, formType) {
    if (!item) return null;
    if (formType === 'reimbursement' || formType === 'rr') {
      return toCents(item.amount);
    }
    var price = parseMoney(item.price);
    if (price != null) return roundCents(price * qtyOf(item) * 100);
    return toCents(item.total);
  }

  // Drop rows with no description and no money (blank rows the user left
  // behind, or the default qty=1 row) so they do not use up form slots.
  function cleanItems(items) {
    return (items || []).filter(function (it) {
      if (!it) return false;
      if (!isBlank(it.desc)) return true;
      return !isBlank(it.price) || !isBlank(it.amount) || !isBlank(it.total);
    });
  }

  // ── Page planning ────────────────────────────────────────────────────────
  function chunkPages(items, formType, rowsPerPage) {
    var per = Math.max(1, Math.floor(rowsPerPage) || 1);
    var clean = cleanItems(items);
    var pageCount = Math.max(1, Math.ceil(clean.length / per));
    var pages = [];
    var running = 0;
    for (var p = 0; p < pageCount; p++) {
      var slice = clean.slice(p * per, (p + 1) * per);
      var pageSum = 0;
      var rows = slice.map(function (item) {
        var cents = lineTotalCents(item, formType);
        if (cents != null) pageSum += cents;
        return { item: item, cents: cents };
      });
      running += pageSum;
      pages.push({
        index: p,
        number: p + 1,
        count: pageCount,
        rows: rows,
        pageSubtotalCents: pageSum,
        runningSubtotalCents: running,
        isLast: p === pageCount - 1
      });
    }
    return { pages: pages, subtotalCents: running, itemCount: clean.length };
  }

  function planPrfPages(items, shippingStr, rowsPerPage) {
    var plan = chunkPages(items, 'purchase', rowsPerPage || PRF_ROWS_PER_PAGE);
    var ship = toCents(shippingStr);
    plan.shippingCents = ship == null ? 0 : ship;
    plan.grandTotalCents = plan.subtotalCents + plan.shippingCents;
    return plan;
  }

  function planRrPages(items, taxStr, rowsPerPage) {
    var plan = chunkPages(items, 'reimbursement', rowsPerPage || RR_ROWS_PER_PAGE);
    var tax = toCents(taxStr);
    plan.taxCents = tax == null || tax < 0 ? 0 : tax;
    plan.reimbursableCents = Math.max(0, plan.subtotalCents - plan.taxCents);
    return plan;
  }

  // Unit rate for the RR "Rate" column: line total / qty, in cents.
  function rateCents(lineCents, qty) {
    var q = parseMoney(qty);
    if (q == null || q <= 0) return lineCents;
    return roundCents(lineCents / q);
  }

  function pageLabel(number, count) {
    return count > 1 ? 'Page ' + number + ' of ' + count : '';
  }

  // ── Text fitting ─────────────────────────────────────────────────────────
  // Standard PDF fonts (Helvetica) only encode WinAnsi; swap the usual
  // offenders for ASCII and replace anything else so drawText never throws.
  function pdfSafeText(str) {
    return String(str == null ? '' : str)
      .replace(/[‘’‚′]/g, "'")
      .replace(/[“”„″]/g, '"')
      .replace(/[–—−]/g, '-')
      .replace(/…/g, '...')
      .replace(/[  -​ ]/g, ' ')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[^\x20-\x7E\xA1-\xFF]/g, '?');
  }

  // Greedy word wrap. Lines keep their trailing spaces so lines.join('') is
  // exactly the input; words wider than maxWidth are split by character.
  function wrapText(text, measure, maxWidth, size) {
    var str = String(text == null ? '' : text);
    if (!str) return [];
    var words = str.match(/\s*\S+\s*/g) || [str];
    var lines = [];
    var current = '';
    function width(s) { return measure(s.replace(/\s+$/, ''), size); }
    function pushLong(word) {
      var rest = word;
      while (rest && width(rest) > maxWidth) {
        var cut = 1;
        while (cut < rest.length && width(rest.slice(0, cut + 1)) <= maxWidth) cut++;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      return rest;
    }
    words.forEach(function (w) {
      if (!current) { current = pushLong(w); return; }
      if (width(current + w) <= maxWidth) { current += w; return; }
      lines.push(current);
      current = pushLong(w);
    });
    if (current) lines.push(current);
    return lines;
  }

  // Fit text into a column: shrink from opts.size (8) down to opts.minSize
  // (6) on one line; if it still does not fit, wrap to opts.maxLines (2),
  // shrinking further (down to opts.floorSize, 4.5) if needed. Text is never
  // dropped: as a last resort it returns more lines at the floor size.
  // measure(text, size) -> width, e.g. font.widthOfTextAtSize.
  function fitText(text, measure, maxWidth, opts) {
    opts = opts || {};
    var size = opts.size || 8;
    var minSize = opts.minSize || 6;
    var floorSize = opts.floorSize || 4.5;
    var maxLines = opts.maxLines || 2;
    var step = 0.5;
    var str = String(text == null ? '' : text);
    if (!str) return { size: size, lines: [] };
    var s;
    for (s = size; s >= minSize - 1e-9; s -= step) {
      if (measure(str, s) <= maxWidth) return { size: s, lines: [str] };
    }
    var lines;
    for (s = minSize; s >= floorSize - 1e-9; s -= step) {
      lines = wrapText(str, measure, maxWidth, s);
      if (lines.length <= maxLines) return { size: s, lines: lines };
    }
    return { size: floorSize, lines: wrapText(str, measure, maxWidth, floorSize) };
  }

  // Baselines for `lineCount` lines of `size` text centred on a table row
  // whose single-line baseline is rowY (8pt text).
  function lineBaselines(rowY, lineCount, size) {
    if (lineCount <= 1) return [rowY];
    var lead = size * 1.1;
    var centre = rowY + 3.6;
    var out = [];
    for (var i = 0; i < lineCount; i++) {
      out.push(centre + ((lineCount - 1) / 2 - i) * lead - 0.35 * size);
    }
    return out;
  }

  // ── File lists (multi-file uploads) ──────────────────────────────────────
  function fileKey(f) {
    if (!f) return '';
    return [f.name || '', f.size == null ? '' : f.size, f.lastModified == null ? '' : f.lastModified].join('|');
  }

  function toArray(arrayLike) {
    if (!arrayLike) return [];
    if (Array.isArray(arrayLike)) return arrayLike.slice();
    var out = [];
    var n = arrayLike.length || 0;
    for (var i = 0; i < n; i++) out.push(arrayLike[i] || (arrayLike.item && arrayLike.item(i)));
    return out;
  }

  // Append new files after the existing ones, skipping exact duplicates
  // (same name + size + lastModified). Returns a new array.
  function addFiles(existingList, newFiles) {
    var out = (existingList || []).slice();
    var seen = {};
    out.forEach(function (f) { seen[fileKey(f)] = true; });
    toArray(newFiles).forEach(function (f) {
      if (!f) return;
      var k = fileKey(f);
      if (seen[k]) return;
      seen[k] = true;
      out.push(f);
    });
    return out;
  }

  function removeFileAt(list, index) {
    var out = (list || []).slice();
    if (index >= 0 && index < out.length) out.splice(index, 1);
    return out;
  }

  function isPdfFile(f) {
    if (!f) return false;
    return f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  }

  function isHeicFile(f) {
    if (!f) return false;
    return /heic|heif/i.test(f.type || '') || /\.(heic|heif)$/i.test(f.name || '');
  }

  function isImageFile(f) {
    if (!f || isPdfFile(f)) return false;
    return /^image\//i.test(f.type || '') || isHeicFile(f) ||
      /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i.test(f.name || '');
  }

  function firstImageIndex(list) {
    var l = list || [];
    for (var i = 0; i < l.length; i++) if (isImageFile(l[i])) return i;
    return -1;
  }

  function plural(n, word, pluralWord) {
    return n + ' ' + (n === 1 ? word : (pluralWord || word + 's'));
  }

  // "3 files attached" / "1 file attached" / "No files attached"
  function summarizeFiles(list, noun) {
    var n = (list || []).length;
    var word = noun ? noun + ' file' : 'file';
    if (!n) return 'No ' + word + 's attached';
    return plural(n, word) + ' attached';
  }

  function formatFileSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // Merge OCR / extraction results from several files, in file order:
  // vendor and date come from the first file that has them, items are
  // concatenated, and tax / total are summed (in cents).
  // Each result: { vendor, date, items: [], tax, total } (any may be missing).
  function mergeExtractions(results) {
    var out = { vendor: '', date: '', items: [], tax: '', total: '', vendors: [] };
    var taxCents = 0, hasTax = false, totalCents = 0, hasTotal = false;
    (results || []).forEach(function (r) {
      if (!r) return;
      var v = String(r.vendor || '').trim();
      if (v) {
        if (!out.vendor) out.vendor = v;
        if (out.vendors.indexOf(v) === -1) out.vendors.push(v);
      }
      if (!out.date && r.date) out.date = r.date;
      (r.items || []).forEach(function (it) { if (it) out.items.push(it); });
      var t = toCents(r.tax);
      if (t != null) { taxCents += t; hasTax = true; }
      var tot = toCents(r.total);
      if (tot != null) { totalCents += tot; hasTotal = true; }
    });
    if (hasTax) out.tax = formatCents(taxCents);
    if (hasTotal) out.total = formatCents(totalCents);
    return out;
  }

  // ── pdf-lib helpers (dependencies passed in) ─────────────────────────────
  // Make a document with `count` copies of the template's first page.
  // Sheet 1 is the template document itself, so a one-sheet form is the same
  // file as before; extra sheets are fresh copies of the blank template page.
  async function createSheetDoc(PDFLib, templateBytes, count) {
    var n = Math.max(1, count || 1);
    var doc;
    if (templateBytes) {
      try {
        doc = await PDFLib.PDFDocument.load(templateBytes);
        if (n > 1) {
          var src = await PDFLib.PDFDocument.load(templateBytes);
          for (var i = 1; i < n; i++) {
            var copied = await doc.copyPages(src, [0]);
            doc.addPage(copied[0]);
          }
        }
        return { doc: doc, sheets: doc.getPages().slice(0, n) };
      } catch (e) { doc = null; }
    }
    doc = await PDFLib.PDFDocument.create();
    for (var j = 0; j < n; j++) doc.addPage([612, 792]);
    return { doc: doc, sheets: doc.getPages() };
  }

  // Draw text fitted to maxWidth (shrinks, then wraps to two lines).
  function drawFitted(page, font, text, x, y, maxWidth, opts) {
    var str = pdfSafeText(text).replace(/\s+/g, ' ').trim();
    if (!str) return;
    opts = opts || {};
    var fit = fitText(str, function (s, size) { return font.widthOfTextAtSize(s, size); }, maxWidth, opts);
    var ys = lineBaselines(y, fit.lines.length, fit.size);
    fit.lines.forEach(function (line, i) {
      page.drawText(line.replace(/\s+$/, ''), { x: x, y: ys[i], size: fit.size, font: font, color: opts.color });
    });
  }

  // Small "Page N of M" in the top-right corner (only when M > 1).
  function drawPageLabel(page, font, number, count, color) {
    var label = pageLabel(number, count);
    if (!label) return;
    var size = 8;
    var w = font.widthOfTextAtSize(label, size);
    var pw = page.getWidth ? page.getWidth() : 612;
    var ph = page.getHeight ? page.getHeight() : 792;
    page.drawText(label, { x: pw - 36 - w, y: ph - 22, size: size, font: font, color: color });
  }

  // Append every uploaded file after the form sheets: PDF pages are copied
  // as-is, images get one letter page each, scaled to fit. A file that fails
  // is skipped and reported; the rest are still attached.
  //   toJpeg(file, maxDim, quality) -> Promise<{ bytes }>   (browser canvas)
  //   opts.label: heading prefix for image pages ('Attached receipt')
  // Resolves { attached: n, failed: [{ name, error }] }.
  async function appendFilesToPdf(PDFLib, doc, font, color, files, toJpeg, opts) {
    opts = opts || {};
    var list = files || [];
    var label = opts.label || 'Attached file';
    var out = { attached: 0, failed: [] };
    for (var i = 0; i < list.length; i++) {
      var file = list[i];
      try {
        if (isPdfFile(file)) {
          var src = await PDFLib.PDFDocument.load(await file.arrayBuffer());
          var copied = await doc.copyPages(src, src.getPageIndices());
          if (!copied.length) throw new Error('PDF has no pages');
          copied.forEach(function (p) { doc.addPage(p); });
        } else {
          var img;
          try {
            img = await doc.embedJpg((await toJpeg(file, 1600, 0.82)).bytes);
          } catch (bigErr) {
            img = await doc.embedJpg((await toJpeg(file, 1200, 0.65)).bytes);
          }
          var pageW = 612, pageH = 792, margin = 36, header = 28;
          var page = doc.addPage([pageW, pageH]);
          var scale = Math.min((pageW - margin * 2) / img.width, (pageH - margin - header) / img.height, 1);
          var w = img.width * scale, h = img.height * scale;
          var heading = list.length > 1
            ? label + ' ' + (i + 1) + ' of ' + list.length + ': ' + pdfSafeText(file.name || '')
            : label;
          drawFitted(page, font, heading, margin, pageH - 24, pageW - margin * 2, { size: 11, minSize: 7, maxLines: 1, color: color });
          page.drawImage(img, { x: (pageW - w) / 2, y: margin, width: w, height: h });
        }
        out.attached++;
      } catch (e) {
        out.failed.push({ name: (file && file.name) || ('file ' + (i + 1)), error: (e && e.message) || String(e) });
      }
    }
    return out;
  }

  return {
    PRF_ROWS_PER_PAGE: PRF_ROWS_PER_PAGE,
    RR_ROWS_PER_PAGE: RR_ROWS_PER_PAGE,
    parseMoney: parseMoney,
    roundCents: roundCents,
    toCents: toCents,
    formatCents: formatCents,
    formatDollars: formatDollars,
    lineTotalCents: lineTotalCents,
    cleanItems: cleanItems,
    planPrfPages: planPrfPages,
    planRrPages: planRrPages,
    rateCents: rateCents,
    pageLabel: pageLabel,
    pdfSafeText: pdfSafeText,
    wrapText: wrapText,
    fitText: fitText,
    lineBaselines: lineBaselines,
    fileKey: fileKey,
    addFiles: addFiles,
    removeFileAt: removeFileAt,
    isPdfFile: isPdfFile,
    isHeicFile: isHeicFile,
    isImageFile: isImageFile,
    firstImageIndex: firstImageIndex,
    summarizeFiles: summarizeFiles,
    plural: plural,
    formatFileSize: formatFileSize,
    mergeExtractions: mergeExtractions,
    createSheetDoc: createSheetDoc,
    drawFitted: drawFitted,
    drawPageLabel: drawPageLabel,
    appendFilesToPdf: appendFilesToPdf
  };
});
