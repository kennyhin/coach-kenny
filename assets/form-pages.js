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

  // "$1,725.00" (thousands separators, for messages)
  function formatDollarsGrouped(cents) {
    var s = formatDollars(cents);
    var m = s.match(/^(-?\$)(\d+)(\.\d\d)$/);
    return m ? m[1] + m[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + m[3] : s;
  }

  // A tax / total that reads as zero or blank counts as "not shown".
  function shownCents(v) {
    var c = toCents(v);
    return c == null || c === 0 ? null : c;
  }

  // Amazon prints "2 of: Cones"; the quantity is kept in qty, so drop it.
  function stripQtyPrefix(desc) {
    return String(desc == null ? '' : desc).replace(/^\s*\d+\s*of\s*:\s*/i, '').trim();
  }

  // Line total in cents for an extracted row: amount, else total, else
  // unit_price x qty (phone screenshots print only the unit price + "Qty: n").
  function extractedLineCents(it) {
    if (!it) return null;
    var c = toCents(it.amount);
    if (c == null) c = toCents(it.total);
    if (c == null) {
      var up = parseMoney(it.unit_price);
      if (up != null) c = roundCents(up * qtyOf(it) * 100);
    }
    return c;
  }

  var SHIPPING_RE = /\b(shipping|delivery|handling|freight)\b/i;
  function adjustmentKind(adj) {
    var desc = String((adj && adj.desc) || '');
    if (SHIPPING_RE.test(desc)) return 'shipping';
    var k = String((adj && adj.kind) || '').toLowerCase();
    return k === 'discount' || k === 'shipping' || k === 'fee' ? k : 'other';
  }

  // Adjustments -> form rows. Every non-shipping line is its own signed row
  // (qty 1); shipping lines (charge + "Free Shipping") are netted into ONE
  // "Shipping & handling" row, left out when they cancel to 0.00.
  function adjustmentRows(adjustments) {
    var rows = [], shipCents = 0, shipAt = -1;
    (adjustments || []).forEach(function (a) {
      if (!a) return;
      var c = toCents(a.amount);
      if (c == null || c === 0) return;
      var kind = adjustmentKind(a);
      if (kind === 'shipping') {
        if (shipAt < 0) shipAt = rows.length;
        shipCents += c;
        return;
      }
      rows.push({ desc: String(a.desc || '').trim() || 'Adjustment', qty: '1', amount: formatCents(c), adjustment: kind, cents: c });
    });
    if (shipCents !== 0) {
      rows.splice(shipAt, 0, { desc: 'Shipping & handling', qty: '1', amount: formatCents(shipCents), adjustment: 'shipping', cents: shipCents });
    }
    return rows;
  }

  function isSummaryPage(r) {
    return !!r && (r.is_order_summary === true || r.is_order_summary === 'true');
  }

  // Amazon order number printed on a page ("114-9833586-7633064"), or ''.
  var ORDER_RE = /\b\d{3}-\d{7}-\d{7}\b/;
  function orderNumberOf(r) {
    var m = String((r && r.order_number) || '').match(ORDER_RE);
    return m ? m[0] : '';
  }

  var QTY_PREFIX_RE = /^\s*(\d+)\s*of\s*:\s*/i;

  // Summary labels that some replies put in items[] ("Promos & discounts
  // 0.00", "Shipping & handling 4.99"): never product rows.
  var LABEL_ROW_RE = /^\s*(promos?(\s*(&|and)\s*discounts?)?|discounts?|promotions?\s+applied|(free\s+)?shipping(\s*(&|and)\s*handling)?|handling|delivery(\s+fee)?|item\(?s\)?\s+subtotal|subtotal|total\s+before\s+tax|(estimated\s+)?(sales\s+)?tax(\s+to\s+be\s+collected)?|grand\s+total|order\s+total|total(\s+for\s+this\s+shipment)?)\s*:?\s*$/i;
  function labelRowKind(desc) {
    var s = String(desc || '');
    if (!LABEL_ROW_RE.test(s)) return null;
    if (/promo|discount/i.test(s)) return 'discount';
    if (SHIPPING_RE.test(s)) return 'shipping';
    return 'drop';                                   // subtotal / tax / total
  }

  // ── Non-item rows (defense in depth; mirrors prf-app line-item-guards) ───
  // Payment-history / payment-method rows ("Mastercard - 2826", "Receipt number").
  var PAYMENT_CARD_RE = /^(visa|mastercard|master\s+card|amex|american\s+express|discover|paypal|apple\s+pay|google\s+pay|link|bank|ach|debit(\s+card)?|credit(\s+card)?)\b.*(\d{4}|ending|\*{2,}|[\u2022\u00b7]{2,})/i;
  var PAYMENT_LABEL_RE = /^(payment\s+history|payment\s+method|amount\s+paid|receipt\s+(number|no\.?|#)|paid\s+(with|by)|card\s+ending)\b/i;
  function isPaymentRow(desc) {
    var s = String(desc == null ? '' : desc).replace(/\s+/g, ' ').trim();
    return !!s && (PAYMENT_CARD_RE.test(s) || PAYMENT_LABEL_RE.test(s));
  }
  // Summary labels only when the whole description IS the label.
  var SUMMARY_ROW_RE = /^(subtotal|sub-total|(grand|order|payment|invoice|net)\s+total|total(\s+(before|excluding|excl\.?|after)\s+tax|\s+due)?|amount\s+(paid|due|charged)|balance(\s+due)?)\s*:?$/i;
  function isSummaryRow(desc) {
    return SUMMARY_ROW_RE.test(String(desc == null ? '' : desc).replace(/\s+/g, ' ').trim());
  }
  // Description that is ONLY a date or date range ("Dec 17, 2026\u2013Jan 17, 2027").
  var MONTH_RE = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  var ONE_DATE = '(?:' + MONTH_RE + '\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?|\\d{1,2}\\s+' + MONTH_RE + '(?:,?\\s*\\d{4})?|\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{2,4})';
  var DATE_SEP = '(?:\\s*[-\u2013\u2014\u2212~]\\s*|\\s+(?:to|through|thru)\\s+)';
  var DATE_ONLY_RE = new RegExp('^(?:(?:billing|service|subscription|coverage|invoice)?\\s*period\\s*:?\\s*)?\\(?' + ONE_DATE + '(?:' + DATE_SEP + ONE_DATE + ')?\\)?$', 'i');
  function isDateOrPeriod(desc) {
    var s = String(desc == null ? '' : desc).replace(/\s+/g, ' ').trim();
    return !!s && DATE_ONLY_RE.test(s);
  }
  // True for a row that must never become a form line: blank (no description
  // and no non-zero money), payment-history, or summary rows. Date-only rows
  // are handled by the caller (they need to know whether money is present).
  function isNonItemRow(desc, money1, money2) {
    var d = String(desc == null ? '' : desc).replace(/\s+/g, ' ').trim();
    if (!d) {
      var a = parseMoney(money1), b = parseMoney(money2);
      return !(a != null && a !== 0) && !(b != null && b !== 0);
    }
    return isPaymentRow(d) || isSummaryRow(d);
  }

  function copyRow(it) {
    var row = {};
    for (var k in it) if (Object.prototype.hasOwnProperty.call(it, k)) row[k] = it[k];
    return row;
  }

  // One extracted item -> form row: "N of:" stripped (qty from it when
  // missing), amount = qty x unit_price when only the unit price was read or
  // the amount read is just the unit price of a qty > 1 line.
  function itemRow(it) {
    var row = copyRow(it);
    var desc = String(row.desc == null ? '' : row.desc);
    var m = desc.match(QTY_PREFIX_RE);
    var prefixed = !!m || row.of_qty != null;
    if (m) {
      if (isBlank(row.qty)) row.qty = m[1];
      desc = desc.replace(QTY_PREFIX_RE, '');
    }
    if (row.desc != null || m) row.desc = desc.trim();
    var q = qtyOf(row);
    var up = parseMoney(row.unit_price);
    var amt = toCents(row.amount);
    if (up != null) {
      var line = roundCents(up * q * 100);
      if (amt == null) row.amount = formatCents(line);
      else if (q > 1 && amt === roundCents(up * 100) && line !== amt) row.amount = formatCents(line);
    } else if (amt == null && !isBlank(row.total)) {
      var t = toCents(row.total);
      if (t != null) row.amount = formatCents(t);
    }
    var flagged = row.continues_previous === true || row.continues_previous === 'true';
    delete row.of_qty;
    delete row.continues_previous;
    return { row: row, prefixed: prefixed, flagged: flagged };
  }

  // A page's items in page order, with page-break fragments appended to the
  // previous item (across the page boundary). A fragment is a row flagged
  // continues_previous, or the FIRST item of a page (not the file's first
  // page) with no amount, no unit price and no "N of:" prefix.
  // pages: [{ r, n }] in page order. Returns per page { items, adjustments }.
  function pageRows(pages) {
    var prev = null;
    return pages.map(function (p, pi) {
      var items = [], extraAdj = [];
      (p.r.items || []).forEach(function (it, ii) {
        if (!it) return;
        var x = itemRow(it);
        var row = x.row;
        var noMoney = isBlank(row.amount) && isBlank(row.unit_price);
        if (isNonItemRow(row.desc, row.amount, row.unit_price)) return;
        if (noMoney && isDateOrPeriod(row.desc)) return;   // billing-period sub-line
        var kind = labelRowKind(row.desc);
        if (kind) {
          if (kind !== 'drop') extraAdj.push({ desc: row.desc, amount: row.amount, kind: kind });
          return;
        }
        // A fragment follows an earlier item: flagged continues_previous
        // (same page or across a page break), or a later page's first item.
        var fragment = prev && noMoney &&
          (x.flagged || (pi > 0 && ii === 0 && !x.prefixed));
        if (fragment) {
          var tail = String(row.desc || '').replace(/\s+/g, ' ').trim();
          if (tail) prev.desc = String(prev.desc || '').replace(/\s+$/, '') + ' ' + tail;
          return;
        }
        items.push(row);
        prev = row;
      });
      return { items: items, adjustments: (p.r.adjustments || []).concat(extraAdj) };
    });
  }

  var near = function (a, b) { return Math.abs(a - b) <= 1; };

  // Decide one order / receipt: sum its rows, then how much tax to deduct.
  //  TB printed and rows = TB -> pre-tax, deduct 0
  //  else G printed: G = rows + T -> pre-tax (0); G = rows, T > 0 -> deduct T
  //  otherwise deduct T (old behaviour).
  // mismatch: TB printed and rows != TB; no TB: G printed and fits none of
  // rows + T, rows, rows - T.
  // A reader that only saw a unit price sometimes returns it as the line
  // amount of a qty > 1 row. When the printed pre-tax total is higher than
  // the rows by exactly what those rows are short, fix them (one unique
  // combination of rows only). Mutates the item rows.
  function repairUnitAmounts(items, adjustments, targetCents) {
    var base = 0;
    items.forEach(function (row) { var c = toCents(row.amount); if (c != null) base += c; });
    adjustmentRows(adjustments).forEach(function (row) { base += row.cents; });
    var gap = targetCents - base;
    if (gap <= 0) return false;
    var cand = [];
    items.forEach(function (row) {
      var q = parseInt(row.qty, 10), a = toCents(row.amount), u = toCents(row.unit_price);
      if (q > 1 && a != null && a > 0 && (u == null || u === a)) cand.push({ row: row, extra: (q - 1) * a, q: q, a: a });
    });
    if (!cand.length || cand.length > 16) return false;
    var hits = [];
    for (var m = 1; m < (1 << cand.length) && hits.length < 2; m++) {
      var t = 0;
      for (var k = 0; k < cand.length; k++) if (m & (1 << k)) t += cand[k].extra;
      if (t === gap) hits.push(m);
    }
    if (hits.length !== 1) return false;
    cand.forEach(function (c, k) {
      if (!(hits[0] & (1 << k))) return;
      c.row.unit_price = c.row.unit_price || formatCents(c.a);
      c.row.amount = formatCents(c.q * c.a);
    });
    return true;
  }

  function decideGroup(g, items, adjustments) {
    if (g.totalBeforeTaxCents != null) repairUnitAmounts(items, adjustments, g.totalBeforeTaxCents);
    var rows = [], sum = 0, count = 0;
    items.forEach(function (row) {
      var c = toCents(row.amount);
      if (c != null) { sum += c; count++; }
      rows.push(row);
    });
    adjustmentRows(adjustments).forEach(function (row) {
      sum += row.cents; count++;
      delete row.cents;
      rows.push(row);
    });
    g.rows = rows;
    g.itemsCents = sum;
    g.itemCount = count;
    var G = g.printedTotalCents, B = g.totalBeforeTaxCents, T = g.taxCents || 0;
    g.taxMode = 'unknown';
    g.deductTaxCents = T;
    if (count) {
      if (B != null && near(sum, B)) { g.taxMode = 'pre-tax'; g.deductTaxCents = 0; }
      else if (G != null) {
        if (near(G, sum + T)) { g.taxMode = 'pre-tax'; g.deductTaxCents = 0; }
        else if (T > 0 && near(G, sum)) g.taxMode = 'included';
      }
    }
    g.mismatch = false;
    if (count) {
      if (B != null) g.mismatch = !near(sum, B);
      else if (G != null) g.mismatch = !(near(G, sum + T) || near(G, sum) || near(G, sum - T));
    }
    g.notDeductedTaxCents = T > 0 && !g.deductTaxCents ? T : 0;
    return g;
  }

  function lastShownIn(pages, field) {
    var v = null;
    pages.forEach(function (r) { var c = shownCents(r[field]); if (c != null) v = c; });
    return v;
  }

  // Old rule (no order numbers in the file): the order summary page wins,
  // else the last page that shows a tax / total; adjustments from the
  // summary, else from every page.
  function finishFileGroup(g, list) {
    var pages = list.map(function (x) { return x.r; });
    var summaryAt = -1;
    pages.forEach(function (r, i) { if (isSummaryPage(r)) summaryAt = i; });
    var items = [], adjustments = [];
    list.forEach(function (x) { items = items.concat(x.rows.items); });
    if (summaryAt >= 0) {
      var s = pages[summaryAt];
      g.taxCents = shownCents(s.tax);
      g.printedTotalCents = shownCents(s.total);
      if (g.printedTotalCents == null) g.printedTotalCents = lastShownIn(pages, 'total');
      g.totalBeforeTaxCents = shownCents(s.total_before_tax);
      adjustments = list[summaryAt].rows.adjustments;
    } else {
      g.taxCents = lastShownIn(pages, 'tax');
      g.printedTotalCents = lastShownIn(pages, 'total');
      g.totalBeforeTaxCents = lastShownIn(pages, 'total_before_tax');
      list.forEach(function (x) { adjustments = adjustments.concat(x.rows.adjustments); });
    }
    g.hasOrderSummary = summaryAt >= 0;
    return decideGroup(g, items, adjustments);
  }

  // Order rule: tax = the order's last summary page, else the SUM of its
  // pages' taxes (separate shipments; a page repeating the same tax + total
  // as an earlier page counts once). Totals from the summary page(s) (last
  // shown), else the last page that shows one.
  function finishOrderGroup(g, list) {
    var pages = list.map(function (x) { return x.r; });
    var summaries = [], summaryIdx = [];
    pages.forEach(function (r, i) { if (isSummaryPage(r)) { summaries.push(r); summaryIdx.push(i); } });
    var items = [], adjustments = [];
    list.forEach(function (x) { items = items.concat(x.rows.items); });
    if (summaries.length) {
      var s = summaries[summaries.length - 1];
      g.taxCents = shownCents(s.tax);
      g.totalBeforeTaxCents = lastShownIn(summaries, 'total_before_tax');
      g.printedTotalCents = lastShownIn(summaries, 'total');
      adjustments = list[summaryIdx[summaryIdx.length - 1]].rows.adjustments;
    } else {
      var seen = {}, tax = 0, any = false;
      pages.forEach(function (r) {
        var c = shownCents(r.tax);
        if (c == null) return;
        var tot = shownCents(r.total);
        var sig = tot == null ? null : c + '|' + tot + '|' + shownCents(r.total_before_tax);
        if (sig && seen[sig]) return;
        if (sig) seen[sig] = true;
        tax += c; any = true;
      });
      g.taxCents = any ? tax : null;
      g.totalBeforeTaxCents = lastShownIn(pages, 'total_before_tax');
      g.printedTotalCents = lastShownIn(pages, 'total');
      list.forEach(function (x) { adjustments = adjustments.concat(x.rows.adjustments); });
    }
    g.hasOrderSummary = summaries.length > 0;
    return decideGroup(g, items, adjustments);
  }

  // One uploaded file -> its rows and numbers (see mergeExtractionsByFile).
  function finishReceipt(rec) {
    var list = rec.pages.map(function (p, i) { return { r: p.r, n: p.n, i: i }; });
    list.sort(function (a, b) {
      if (a.n != null && b.n != null && a.n !== b.n) return a.n - b.n;
      return a.i - b.i;
    });
    var rowsByPage = pageRows(list);
    list.forEach(function (x, i) { x.rows = rowsByPage[i]; });

    var usesOrders = list.some(function (x) { return !!orderNumberOf(x.r); });
    if (usesOrders) {
      // An Amazon Business invoice prints an Order # on every item but has ONE invoice summary
      // covering all of them: its total before tax equals ALL the file's rows, not one order's.
      // That is a single receipt (file rule), not several orders.
      var sums = list.filter(function (x) { return isSummaryPage(x.r); });
      var tbs = {};
      sums.forEach(function (x) { var c = shownCents(x.r.total_before_tax); tbs[c == null ? 'none' : c] = true; });
      var tbKeys = Object.keys(tbs);
      if (sums.length && tbKeys.length === 1 && tbKeys[0] !== 'none') {
        var tb = Number(tbKeys[0]);
        var all = 0;
        list.forEach(function (x) {
          x.rows.items.forEach(function (row) { var c = toCents(row.amount); if (c != null) all += c; });
        });
        adjustmentRows(sums[sums.length - 1].rows.adjustments).forEach(function (row) { all += row.cents; });
        if (near(all, tb)) usesOrders = false;
      }
    }
    var groups = [];
    if (usesOrders) {
      var current = '', byOrder = {};
      list.forEach(function (x) {
        var num = orderNumberOf(x.r);
        if (num) current = num;
        var g = byOrder['o' + current];
        if (!g) { g = byOrder['o' + current] = { orderNumber: current, list: [] }; groups.push(g); }
        g.list.push(x);
      });
      groups.forEach(function (g) {
        g.pageNumbers = g.list.map(function (x) { return x.n; });
        finishOrderGroup(g, g.list);
        delete g.list;
      });
    } else {
      var only = { orderNumber: '', pageNumbers: list.map(function (x) { return x.n; }) };
      finishFileGroup(only, list);
      groups.push(only);
    }

    var rows = [], sum = 0, count = 0, deduct = 0, notDeducted = 0;
    var tax = null, total = null, before = null, mismatch = false, modes = {};
    var add = function (acc, v) { return v == null ? acc : (acc || 0) + v; };
    groups.forEach(function (g) {
      g.rows.forEach(function (r) { rows.push(r); });
      sum += g.itemsCents; count += g.itemCount;
      deduct += g.deductTaxCents || 0;
      notDeducted += g.notDeductedTaxCents || 0;
      tax = add(tax, g.taxCents);
      total = add(total, g.printedTotalCents);
      before = add(before, g.totalBeforeTaxCents);
      if (g.mismatch) mismatch = true;
      modes[g.taxMode] = true;
    });
    groups.forEach(function (g) { delete g.rows; });
    var modeList = Object.keys(modes);
    rec.rows = rows;
    rec.itemsCents = sum;
    rec.itemCount = count;
    rec.taxCents = tax;
    rec.printedTotalCents = total;
    rec.totalBeforeTaxCents = before;
    rec.deductTaxCents = deduct;
    rec.notDeductedTaxCents = notDeducted;
    rec.taxMode = modeList.length === 1 ? modeList[0] : 'mixed';
    rec.mismatch = mismatch;
    rec.hasOrderSummary = groups.some(function (g) { return g.hasOrderSummary; });
    rec.usesOrderNumbers = usesOrders;
    rec.orders = groups;
    delete rec.pages;
    return rec;
  }

  // Reimbursement merge, one receipt per uploaded FILE.
  // pageResults: [{ value, fileIndex, fileName, pageNumber }]
  // (CKPageReader.mergePassByFile). Pages are put in page-number order per
  // file, whatever order they finished in. A plain extraction (no `value`)
  // is treated as its own one-page file, so older callers still work.
  //  - vendor / date: first page that has them.
  //  - items: every page, in order. "N of:" stripped (qty from it when
  //    missing); amount = unit_price x qty when only the unit price was read
  //    or the amount read equals the unit price of a qty > 1 line. A
  //    page-break fragment (continues_previous, or a page's first item with
  //    no money and no "N of:") is appended to the previous item, not a row.
  //    Summary labels read as items ("Promos & discounts 0.00") are not rows.
  //  - ORDER NUMBERS: when any page of the file prints one (order_number),
  //    the file is split into orders (a page without one belongs to the
  //    previous page's order). Per order: tax = its last order-summary
  //    page's, else the sum of its pages' taxes (one per shipment); total /
  //    total before tax from its summary page; adjustments from its summary
  //    page, else every page. The file's tax = the orders' taxes added up.
  //  - No order number anywhere (old rule): if a page has is_order_summary,
  //    the file's tax, totals and adjustments come from the LAST such page;
  //    otherwise the last page that shows a tax / total (blank / 0.00 = not
  //    shown) and every page's adjustments.
  //  - adjustments become signed rows after their order's / file's items
  //    (discounts negative); shipping lines are netted into one row, none
  //    if 0.00.
  //  - tax deducted, decided per order (per file in the old rule):
  //    printed total before tax = rows -> amounts are pre-tax, deduct 0;
  //    printed total = rows + tax -> pre-tax, deduct 0;
  //    printed total = rows (and tax > 0) -> tax included, deduct it;
  //    nothing printed / nothing matches -> deduct it (old behaviour).
  //    out.tax = deducted taxes added up (the form's tax box);
  //    out.taxPrinted = the taxes shown on the receipts, added up.
  //  - receipts[]: per-file numbers; receipts[].orders[] per order (or one
  //    entry for the whole file), with `mismatch` when the printed numbers
  //    don't fit the rows (1 cent).
  function mergeExtractionsByFile(pageResults) {
    var out = { vendor: '', date: '', items: [], tax: '', taxPrinted: '', taxNotDeducted: '', total: '', vendors: [], receipts: [], orderCount: 0 };
    var byKey = {};
    (pageResults || []).forEach(function (entry, i) {
      if (!entry) return;
      var wrapped = typeof entry === 'object' && 'value' in entry;
      var r = wrapped ? entry.value : entry;
      if (!r) return;
      var key = wrapped && entry.fileIndex != null ? 'f' + entry.fileIndex
        : wrapped && entry.fileKey ? 'k' + entry.fileKey : 'p' + i;
      var rec = byKey[key];
      if (!rec) {
        rec = byKey[key] = {
          fileIndex: wrapped && entry.fileIndex != null ? entry.fileIndex : i,
          fileName: (wrapped && entry.fileName) || '',
          pages: []
        };
        out.receipts.push(rec);
      }
      var pn = wrapped && entry.pageNumber != null ? Number(entry.pageNumber) : null;
      rec.pages.push({ r: r, n: isFinite(pn) ? pn : null });
    });
    var deducted = 0, printed = 0, hasPrinted = false, totalSum = 0, hasTotal = false, notDeducted = 0;
    out.receipts.forEach(function (rec) {
      finishReceipt(rec);
      rec.rows.forEach(function (row) { out.items.push(row); });
      if (rec.taxCents != null) { printed += rec.taxCents; hasPrinted = true; }
      deducted += rec.deductTaxCents || 0;
      notDeducted += rec.notDeductedTaxCents || 0;
      if (rec.printedTotalCents != null) { totalSum += rec.printedTotalCents; hasTotal = true; }
      if (rec.usesOrderNumbers) {
        out.orderCount += rec.orders.filter(function (g) { return !!g.orderNumber; }).length;
      }
    });
    // vendor / date: first page (in file + page order) that has them
    var sorted = (pageResults || []).map(function (e, i) {
      var wrapped = e && typeof e === 'object' && 'value' in e;
      return { r: wrapped ? e.value : e, f: wrapped && e.fileIndex != null ? e.fileIndex : i, n: wrapped && e.pageNumber != null ? Number(e.pageNumber) : 0, i: i };
    }).filter(function (x) { return x.r; });
    sorted.sort(function (a, b) { return a.f - b.f || a.n - b.n || a.i - b.i; });
    sorted.forEach(function (x) {
      var v = String(x.r.vendor || '').trim();
      if (v) {
        if (!out.vendor) out.vendor = v;
        if (out.vendors.indexOf(v) === -1) out.vendors.push(v);
      }
      if (!out.date && x.r.date) out.date = x.r.date;
    });
    if (deducted > 0) out.tax = formatCents(deducted);
    if (hasPrinted) out.taxPrinted = formatCents(printed);
    if (notDeducted > 0) out.taxNotDeducted = formatCents(notDeducted);
    if (hasTotal) out.total = formatCents(totalSum);
    out.usesOrderNumbers = out.orderCount > 0;
    return out;
  }

  function receiptName(r) {
    return r.fileName || ('File ' + ((r.fileIndex || 0) + 1));
  }

  function mismatchText(name, g) {
    var printed = g.totalBeforeTaxCents != null
      ? 'a total before tax of ' + formatDollarsGrouped(g.totalBeforeTaxCents)
      : 'a total of ' + formatDollarsGrouped(g.printedTotalCents);
    return 'Check: ' + name + ' prints ' + printed +
      ', but its items add up to ' + formatDollarsGrouped(g.itemsCents) + '.';
  }

  // Messages for receipts (or orders) whose printed total doesn't match
  // their items. Orders are named by order number.
  function totalMismatchWarnings(receipts) {
    var out = [];
    (receipts || []).forEach(function (r) {
      if (!r || !r.mismatch) return;
      if (r.usesOrderNumbers && r.orders) {
        r.orders.forEach(function (g) {
          if (!g.mismatch) return;
          out.push(mismatchText(g.orderNumber ? 'order ' + g.orderNumber : receiptName(r), g));
        });
      } else {
        out.push(mismatchText(receiptName(r), r));
      }
    });
    return out;
  }

  // Grey notes for receipts whose tax is printed but NOT deducted because
  // the item amounts are before tax (per file: its orders' taxes added up).
  function taxNotDeductedNotes(receipts) {
    var amount = function (r) {
      if (r.notDeductedTaxCents != null) return r.notDeductedTaxCents;
      return r.taxCents > 0 && !r.deductTaxCents ? r.taxCents : 0;
    };
    var list = (receipts || []).filter(function (r) { return r && amount(r) > 0; });
    var many = (receipts || []).length > 1;
    return list.map(function (r) {
      var msg = 'Tax ' + formatDollarsGrouped(amount(r)) + ' is on the receipt but not in these amounts, so none is deducted.';
      return many ? receiptName(r) + ': ' + msg : msg;
    });
  }

  // "Tax counted once per receipt." / "Tax counted once per order (4 orders)."
  function taxCountNote(receipts) {
    var orders = 0, others = 0;
    (receipts || []).forEach(function (r) {
      if (!r) return;
      if (r.usesOrderNumbers && r.orders) {
        r.orders.forEach(function (g) { if (g.orderNumber) orders++; else others++; });
      } else others++;
    });
    if (!orders) return 'Tax counted once per receipt.';
    var s = 'Tax counted once per order (' + plural(orders, 'order') + ')';
    return s + (others ? ' and once per other receipt.' : '.');
  }

  // ── pdf-lib helpers (dependencies passed in) ─────────────────────────────
  // Make a document with `count` copies of the template's first page.
  // Sheet 1 is the template document itself, so a one-sheet form is the same
  // file as before; extra sheets are fresh copies of the blank template page.
  // continuationTemplateBytes (optional): a copy of the reimbursement template
  // without the Requestor Signature / Date block and the "For Official Use
  // Only" section. When given and the form has more than one sheet, every
  // sheet BEFORE the last one is a copy of it; the last sheet (and any
  // one-sheet form) is the normal template, byte-for-byte as before.
  async function createSheetDoc(PDFLib, templateBytes, count, continuationTemplateBytes) {
    var n = Math.max(1, count || 1);
    var doc;
    if (templateBytes) {
      try {
        doc = await PDFLib.PDFDocument.load(templateBytes);
        if (n > 1) {
          var src = await PDFLib.PDFDocument.load(templateBytes);
          var contSrc = null;
          if (continuationTemplateBytes) {
            try { contSrc = await PDFLib.PDFDocument.load(continuationTemplateBytes); } catch (e2) { contSrc = null; }
          }
          for (var i = 1; i < n; i++) {
            var useCont = contSrc && i < n - 1;
            var copied = await doc.copyPages(useCont ? contSrc : src, [0]);
            doc.addPage(copied[0]);
          }
          if (contSrc) {
            // sheet 1 (the loaded template document) becomes a continuation sheet;
            // the normal template is appended as the LAST sheet.
            var first = await doc.copyPages(contSrc, [0]);
            doc.insertPage(0, first[0]);
            doc.removePage(1);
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
    isNonItemRow: isNonItemRow,
    isDateOrPeriod: isDateOrPeriod,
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
    mergeExtractionsByFile: mergeExtractionsByFile,
    totalMismatchWarnings: totalMismatchWarnings,
    taxNotDeductedNotes: taxNotDeductedNotes,
    taxCountNote: taxCountNote,
    orderNumberOf: orderNumberOf,
    stripQtyPrefix: stripQtyPrefix,
    extractedLineCents: extractedLineCents,
    adjustmentRows: adjustmentRows,
    formatDollarsGrouped: formatDollarsGrouped,
    createSheetDoc: createSheetDoc,
    drawFitted: drawFitted,
    drawPageLabel: drawPageLabel,
    appendFilesToPdf: appendFilesToPdf
  };
});
