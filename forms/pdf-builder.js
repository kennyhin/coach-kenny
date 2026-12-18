// Sheet coordinates are measured from the top left in Letter points.
// The browser preview and PDF renderer consume the same drawing commands.
(() => {
  const cents = (value) =>
    Math.sign(value || 0) *
    Math.round((Math.abs(Number(value) || 0) + Number.EPSILON) * 100);
  const line = (row) => row.amountCents ?? cents(row[2]) * Number(row[1] || 0);
  const sum = (rows) => rows.reduce((total, row) => total + line(row), 0);
  const money = (value) =>
    (value / 100).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
    });
  function computeTotals(draft) {
    const subtotal = sum(draft.items);
    const added =
      draft.kind === "prf"
        ? cents(draft.shipping)
        : draft.inclusive
          ? 0
          : cents(draft.tax);
    return { subtotal, added, total: subtotal + added };
  }
  function paginateRows(kind, rows) {
    const limit = kind === "prf" ? 12 : 10;
    const sheets = [];
    for (let i = 0; i < Math.max(rows.length, 1); i += limit)
      sheets.push(rows.slice(i, i + limit));
    return sheets;
  }
  const margin = 42.84,
    right = 612 - margin;
  function layout(draft, index) {
    const sheets = paginateRows(draft.kind, draft.items),
      rows = sheets[index],
      last = index === sheets.length - 1;
    const prf = draft.kind === "prf",
      commands = [];
    const text = (
      value,
      x,
      y,
      size = 11,
      font = "regular",
      width = right - x,
      align = "left",
    ) =>
      commands.push({
        type: "text",
        value: String(value ?? ""),
        x,
        y,
        size,
        font,
        width,
        align,
      });
    const rule = (y, x = margin, end = right, weight = 0.75) =>
      commands.push({ type: "rule", x, end, y, weight });
    const logoHeight = 28, logoWidth = logoHeight * 900 / 1020;
    commands.push({
      type: "image", src: "/slam-bull.png", x: margin, y: 28,
      width: logoWidth, height: logoHeight,
    });
    text("SLAM! Nevada", margin + logoWidth + 6, 46, 10, "bold");
    text(prf ? "FORM PRF" : "FORM RMB", right, 46, 10, "bold", 100, "right");
    rule(58, margin, right, 1.5);
    text(
      prf ? "Purchase Request" : "Reimbursement Request",
      margin,
      105,
      38.56,
      "title",
    );
    const meta = [
      ["Requester", draft.details[0]],
      ["Position / Role", draft.details[1]],
      ["Vendor / Store", draft.details[2]],
      ["Date", draft.details[3]],
    ];
    if (prf)
      meta.push(
        ["Vendor Address", draft.details[4]],
        ["Budget / Center", draft.details[5]],
      );
    meta.forEach(([label, value], i) => {
      const x = margin + (i % 2) * 267,
        y = 135 + Math.floor(i / 2) * 36;
      text(label, x, y, 9);
      text(value, x, y + 15, 12, "bold", 250);
    });
    let y = prf ? 248 : 212;
    text(
      prf ? "Account / Department / Club:" : "Account Name / Event:",
      margin,
      y,
      11,
      "bold",
    );
    rule(y + 1, prf ? 204 : 175);
    y += 34;
    text(
      index ? "CONTINUATION  /  ITEMIZED REQUEST" : "ITEMIZED REQUEST",
      margin,
      y,
      11,
      "serifBold",
    );
    y += 9;
    commands.push({
      type: "fill",
      x: margin,
      y,
      width: right - margin,
      height: 22,
    });
    const widths = [0.51, 0.09, 0.2, 0.2].map((v) => v * (right - margin));
    function cells(values, header = false) {
      let x = margin;
      values.forEach((value, i) => {
        text(
          value,
          i ? x + widths[i] - 4 : x + 4,
          y + 15,
          header ? 10.1 : 12.24,
          header ? "bold" : "regular",
          widths[i] - 8,
          i ? "right" : "left",
        );
        x += widths[i];
      });
    }
    rule(y);
    cells(["Description", "Qty", "Unit price", "Amount"], true);
    y += 22;
    rule(y);
    rows.forEach((row) => {
      cells([row[0], row[1], money(cents(row[2])), money(line(row))]);
      y += 22;
      rule(y);
    });
    function summary(label, amount) {
      y += 20;
      text(label, margin, y, 12, "bold");
      text(money(amount), right, y, 12, "bold", 130, "right");
    }
    if (!last) summary("Sheet subtotal", sum(rows));
    else {
      const totals = computeTotals(draft);
      summary("Subtotal", totals.subtotal);
      summary(
        prf ? "Shipping" : draft.inclusive ? "Tax (included)" : "Tax",
        prf ? totals.added : cents(draft.tax),
      );
      summary("Total", totals.total);
      rule(y + 5, margin, right, 1.5);
      if (!prf) {
        y += 43;
        if (draft.sig)
          commands.push({
            type: "signature",
            x: margin + 112,
            y: y - 24,
            width: 200,
            height: 26,
          });
        text("Requester Signature", margin, y, 11, "bold");
        rule(y + 3, margin + 112, 385);
        text("Date", 398, y);
        text(draft.details[3], 430, y);
        rule(y + 3, 429);
        y += 35;
        text("* For Official Use Only *", margin, y, 14, "serifBold");
        [
          "Payment Method",
          "Number",
          "Date Paid",
          "Received By",
          "Date Approved",
        ].forEach((label, i) => {
          const x = margin + (i % 2) * 265,
            baseline = y + 24 + Math.floor(i / 2) * 24;
          text(label, x, baseline);
          rule(baseline + 1, x + 90, x + 249);
        });
      }
    }
    rule(735);
    text("Finance Office", margin, 751, 9);
    text(
      "Page " + (index + 1) + " of " + sheets.length,
      right,
      751,
      9,
      "regular",
      100,
      "right",
    );
    return commands;
  }
  async function buildPdfBytes(draft) {
    const { PDFDocument, StandardFonts, rgb } = globalThis.PDFLib,
      doc = await PDFDocument.create();
    const fonts = {};
    for (const [key, name] of Object.entries({
      regular: "Helvetica",
      bold: "HelveticaBold",
      title: "TimesRoman",
      serifBold: "TimesRomanBold",
    }))
      fonts[key] = await doc.embedFont(StandardFonts[name]);
    const ink = rgb(17 / 255, 24 / 255, 39 / 255),
      sig = draft.sig && (await doc.embedPng(draft.sig));
    const images = new Map();
    for (const index of paginateRows(draft.kind, draft.items).keys()) {
      const page = doc.addPage([612, 792]);
      for (const c of layout(draft, index)) {
        const y = 792 - c.y;
        if (c.type === "text") {
          const font = fonts[c.font],
            value = globalThis.CKFormPages.pdfSafeText(c.value).replace(
              /\s+/g,
              " ",
            );
          const size = Math.min(
            c.size,
            (c.width * c.size) / (font.widthOfTextAtSize(value, c.size) || 1),
          );
          page.drawText(value, {
            x:
              c.align === "right"
                ? c.x - font.widthOfTextAtSize(value, size)
                : c.x,
            y,
            size,
            font,
            color: ink,
          });
        } else if (c.type === "rule")
          page.drawLine({
            start: { x: c.x, y },
            end: { x: c.end, y },
            thickness: c.weight,
            color: ink,
          });
        else if (c.type === "fill")
          page.drawRectangle({
            x: c.x,
            y: y - c.height,
            width: c.width,
            height: c.height,
            color: rgb(239 / 255, 239 / 255, 239 / 255),
          });
        else if (c.type === "image" || c.type === "signature") {
          let image = sig;
          if (c.type === "image") {
            if (!images.has(c.src)) {
              let embedded = null;
              try {
                const response = await fetch(c.src);
                if (response.ok)
                  embedded = await doc.embedPng(await response.arrayBuffer());
              } catch {
                // The form can still be printed with its text header.
              }
              images.set(c.src, embedded);
            }
            image = images.get(c.src);
          }
          if (!image) continue;
          page.drawImage(image, {
            x: c.x,
            y: y - c.height,
            width: c.width,
            height: c.height,
          });
        }
      }
    }
    for (const file of draft.files) {
      if (globalThis.CKFormPages.isPdfFile(file.original)) {
        const src = await PDFDocument.load(await file.original.arrayBuffer());
        for (const page of await doc.copyPages(src, src.getPageIndices()))
          doc.addPage(page);
      } else
        for (const { blob } of file.units) {
          const bytes = await blob.arrayBuffer();
          const img =
            blob.type === "image/png"
              ? await doc.embedPng(bytes)
              : await doc.embedJpg(bytes);
          const page = doc.addPage([612, 792]),
            size = img.scaleToFit(612 - 2 * margin, 792 - 2 * margin);
          page.drawImage(img, {
            x: (612 - size.width) / 2,
            y: (792 - size.height) / 2,
            ...size,
          });
        }
    }
    return doc.save();
  }
  globalThis.FormdeskPdf = {
    buildPdfBytes,
    paginateRows,
    computeTotals,
    layout,
    line,
    money,
  };
})();
