const $ = (id) => document.getElementById(id),
  paths = {
    clip: "M8 13l6-6a3 3 0 014 4l-8 8a5 5 0 01-7-7L13 2",
    upload: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
    person: "M8 7a4 4 0 108 0 4 4 0 10-8 0M4 21v-2a8 8 0 0116 0v2",
    list: "M4 5h16M4 12h16M4 19h16",
    paper: "M5 2h9l5 5v15H5z M14 2v6h5M8 12h8M8 16h7",
    lock: "M6 10h12v11H6z M8 10V6a4 4 0 018 0v4",
  };
document
  .querySelectorAll("[data-i]")
  .forEach(
    (e) =>
      (e.innerHTML =
        '<svg aria-hidden="true" class="ico" viewBox="0 0 24 24"><path d="' +
        paths[e.dataset.i] +
        '"/></svg>'),
  );
const { layout, computeTotals, paginateRows, line, money } = FormdeskPdf;
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function today() {
  const now = new Date();
  return new Date(now - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
function draft(kind) {
  return {
    kind,
    details: ["", "", "", today(), "", "Operating"],
    shipping: "",
    tax: "",
    inclusive: false,
    sig: "",
    files: [],
    items: [["", 1, ""]],
    page: 0,
    dirty: new Set(),
    removed: new Set(),
    queue: Promise.resolve(),
    pending: 0,
  };
}
const drafts = { prf: draft("prf"), reimbursement: draft("reimbursement") };
function route() {
  const path = location.pathname.replace(/\/$/, "").split("/").pop();
  return path === "reimbursement" ||
    (path === "forms" &&
      new URLSearchParams(location.search).get("tab") === "reimbursement")
    ? "reimbursement"
    : "prf";
}
let kind = route(),
  timer,
  unlocked = false;
const s = () => drafts[kind];
function toast(message) {
  clearTimeout(timer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  timer = setTimeout(() => ($("toast").hidden = true), 6500);
}
const measure = document.createElement("canvas").getContext("2d");
function preview() {
  const d = s(),
    count = paginateRows(kind, d.items).length;
  d.page = Math.min(d.page, count - 1);
  const content = layout(d, d.page)
    .map((c) => {
      if (c.type === "rule")
        return `<line x1="${c.x}" x2="${c.end}" y1="${c.y}" y2="${c.y}" stroke="currentColor" stroke-width="${c.weight}"/>`;
      if (c.type === "fill")
        return `<rect x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}" fill="#efefef"/>`;
      if (c.type === "signature" || c.type === "image")
        return `<image href="${c.type === "image" ? c.src : d.sig}" x="${c.x}" y="${c.y}" width="${c.width}" height="${c.height}"/>`;
      const family = ["title", "serifBold"].includes(c.font)
          ? "Times New Roman"
          : "Arial",
        weight = ["bold", "serifBold"].includes(c.font) ? "bold" : "normal";
      measure.font = `${weight} ${c.size}px "${family}"`;
      const size = Math.min(
        c.size,
        (c.size * c.width) / (measure.measureText(c.value).width || 1),
      );
      return `<text fill="currentColor" x="${c.x}" y="${c.y}" font-family="${family}" font-weight="${weight}" font-size="${size}" text-anchor="${c.align === "right" ? "end" : "start"}">${esc(c.value)}</text>`;
    })
    .join("");
  $("paper").innerHTML =
    '<svg viewBox="0 0 612 792" role="img" aria-label="Printable form preview">' +
    content +
    "</svg>";
  $("pageNum").textContent = `Page ${d.page + 1} of ${count}`;
  $("prev").disabled = !d.page;
  $("next").disabled = d.page === count - 1;
  const totals = computeTotals(d);
  $("subtotal").textContent = "Subtotal " + money(totals.subtotal);
  $("total").textContent = money(totals.total);
}
let building = false;
function files() {
  $("generate").disabled =
    building || s().pending > 0 || s().files.some((f) => f.busy);
  $("generate").title = s().pending ? "Preparing supporting documents" : "";

  $("count").textContent =
    s().files.reduce((n, f) => n + f.units.length, 0) + " / 15 pages";
  $("files").innerHTML = s()
    .files.map((f, i) => {
      const failed = f.units.findIndex((u) => u.error),
        status = f.busy
          ? "Scanning…"
          : failed < 0
            ? "Extracted"
            : "Review page " + (failed + 1);
      return `<div class="file"><b>${esc(f.original.name)}</b><small>${f.units.length} pages</small><span class="pill end ${status === "Extracted" ? "" : "neutral"}">${status}</span>${failed >= 0 && !f.busy ? `<button data-retry="${i}">Retry</button>` : ""}<button data-remove="${i}" aria-label="Remove file">×</button></div>`;
    })
    .join("");
}
function updateFromPages(d) {
  const entries = d.files.flatMap((f) =>
    f.units.flatMap((u, i) =>
      u.result ? [{ fileIndex: f.id, pageNumber: i + 1, value: u.result }] : [],
    ),
  );
  const old = new Map(d.items.filter((r) => r.key).map((r) => [r.key, r]));
  const manual = d.items.filter((r) => !r.key && (r.touched || r[0] || r[2]));
  const parsed = [];
  function item(key, desc, qty, unit, amount) {
    if (d.removed.has(key)) return;
    const row = [desc, Number(qty) || 1, Number(unit) || 0];
    row.key = key;
    if (amount != null) row.amountCents = amount;
    const prev = old.get(key);
    if (prev?.edited) {
      for (const col of prev.edited) row[col] = prev[col];
      row.edited = prev.edited;
      if (prev.edited.has(1) || prev.edited.has(2)) delete row.amountCents;
    }
    parsed.push(row);
  }
  function field(i, v) {
    if (d.dirty.has(String(i)) || !v) return;
    if (i === 3) {
      const us = String(v).match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
      if (us)
        v = us[3] + "-" + us[1].padStart(2, "0") + "-" + us[2].padStart(2, "0");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    }
    d.details[i] = v;
  }
  if (d.kind === "reimbursement") {
    const merged = CKFormPages.mergeExtractionsByFile(entries);
    field(2, merged.vendor);
    field(3, merged.date);
    // Add only taxes on top of the prices. A matching gross total proves inclusion.
    const included = merged.receipts
      .flatMap((r) => r.orders)
      .reduce((n, g) => n + (g.taxMode === "included" ? g.taxCents : 0), 0);
    d.includedTax = included;
    if (!d.dirty.has("tax"))
      d.tax = merged.taxPrinted
        ? ((CKFormPages.toCents(merged.taxPrinted) - included) / 100).toFixed(2)
        : "";
    merged.receipts.forEach((rec) => {
      const counts = new Map();
      rec.rows.forEach((r) => {
        const occurrence = counts.get(r.desc) || 0;
        counts.set(r.desc, occurrence + 1);
        const qty = Number(r.qty) || 1,
          amount = CKFormPages.toCents(r.amount);
        item(
          r.sourceKey ?? JSON.stringify([rec.fileIndex, r.desc, occurrence]),
          r.desc,
          qty,
          amount == null ? r.unit_price : amount / 100 / qty,
          amount,
        );
      });
    });
  } else {
    const invoices = entries.map((e) => e.value);
    field(2, invoices.find((v) => v.vendor_name)?.vendor_name);
    field(3, invoices.find((v) => v.invoice_date)?.invoice_date);
    field(
      4,
      ["vendor_address_1", "vendor_address_2"]
        .map((k) => invoices.find((v) => v[k])?.[k])
        .filter(Boolean)
        .join(", "),
    );
    if (!d.dirty.has("shipping"))
      d.shipping = d.files.reduce(
        (sum, f) =>
          sum +
          (f.units
            .map((u) => u.result?.shipping)
            .filter(Boolean)
            .at(-1) || 0),
        0,
      );
    entries.forEach((e) =>
      e.value.line_items.forEach((r, i) => {
        if (
          CKFormPages.isNonItemRow(r.description, r.total, r.unit_price) ||
          (!Number(r.total) && !Number(r.unit_price) && CKFormPages.isDateOrPeriod(r.description))
        )
          return;
        item(
          [e.fileIndex, e.pageNumber, i].join("/"),
          r.description,
          r.qty,
          r.unit_price,
        );
      }),
    );
  }
  d.items = [...manual, ...parsed];
  if (!d.items.length) d.items.push(["", 1, ""]);
}
let nextFile = 0;
async function scan(d, file) {
  file.busy = true;
  if (s() === d) files();
  for (const [i, u] of file.units.entries()) {
    if (u.result || !d.files.includes(file)) continue;
    try {
      const prf = d.kind === "prf",
        data = new FormData();
      data.append(
        prf ? "invoice" : "receipt",
        u.blob,
        file.original.name.replace(/\.[^.]+$/, "") + "-p" + (i + 1) + ".jpg",
      );
      data.append(prf ? "part" : "page", `${i + 1}/${file.units.length}`);
      const response = await fetch(
        "https://prf-app.vercel.app/api/" +
          (prf ? "extract" : "extract-reimbursement"),
        { method: "POST", body: data, signal: AbortSignal.timeout(90000) },
      );
      if (!response.ok) throw Error("Reader unavailable");
      const json = await response.json();
      if (json.warning || json.error) throw Error(json.warning || json.error);
      const result = prf ? json.invoice : CKPageReader.normalizeApiData(json);
      if (
        prf
          ? !result?.line_items?.length &&
            !result?.vendor_name &&
            !result?.shipping &&
            !result?.invoice_date
          : !CKPageReader.hasContent(result) && !result.tax && !result.date
      )
        throw Error("Empty extraction");
      if (!prf)
        result.items.forEach(
          (r, j) => (r.sourceKey = [file.id, i, j].join("/")),
        );
      u.result = result;
      u.error = false;
    } catch {
      u.error = true;
    }
  }
  file.busy = false;
  if (!d.files.includes(file)) return;
  if (file.units.some((u) => u.result)) updateFromPages(d);
  if (s() === d) {
    render();
    if (file.units.some((u) => u.error))
      toast("Review the marked page. Retry or enter its items by hand.");
  }
}
function upload(list) {
  const d = s();
  for (const original of Array.from(list)) {
    d.pending++;
    files();
    d.queue = d.queue
      .then(async () => {
        const remaining = 15 - d.files.reduce((n, f) => n + f.units.length, 0);
        const blobs = await CKPageReader.prepareUpload(original, remaining);
        const file = {
          original,
          id: nextFile++,
          units: blobs.map((blob) => ({ blob })),
          busy: true,
        };
        d.files.push(file);
        await scan(d, file);
      })
      .catch((error) => toast(error.message))
      .finally(() => {
        d.pending--;
        if (s() === d) files();
      });
  }
}
$("files").onclick = (e) => {
  const d = s();
  if (e.target.dataset.retry !== undefined) {
    const file = d.files[e.target.dataset.retry];
    if (!file.busy) scan(d, file);
  }
  if (e.target.dataset.remove !== undefined) {
    d.files.splice(Number(e.target.dataset.remove), 1);
    updateFromPages(d);
    render();
  }
};
$("drop").onclick = () => $("picker").click();
$("picker").onchange = (e) => {
  upload(e.target.files);
  e.target.value = "";
};
$("drop").ondragover = (e) => {
  e.preventDefault();
  $("drop").classList.add("drag");
};
$("drop").ondragleave = () => $("drop").classList.remove("drag");
$("drop").ondrop = (e) => {
  e.preventDefault();
  $("drop").classList.remove("drag");
  upload(e.dataTransfer.files);
};
function rows() {
  $("rows").innerHTML = s()
    .items.map(
      (r, i) =>
        "<tr>" +
        r
          .map(
            (v, j) =>
              '<td><input aria-label="' +
              ["Description", "Quantity", "Unit price"][j] +
              " row " +
              (i + 1) +
              '" data-r="' +
              i +
              '" data-c="' +
              j +
              '" ' +
              (j
                ? 'type="number" step="' + (j === 1 ? '1" min="0' : ".01") + '"'
                : "") +
              ' value="' +
              esc(j === 2 && v !== "" ? Number(v).toFixed(2) : v) +
              '"></td>',
          )
          .join("") +
        "<td>" +
        money(line(r)) +
        '</td><td><button aria-label="Remove row ' +
        (i + 1) +
        '" data-del="' +
        i +
        '">×</button></td></tr>',
    )
    .join("");
  preview();
}
$("rows").oninput = (e) => {
  const { r, c } = e.target.dataset,
    row = s().items[r],
    col = Number(c);
  row[col] =
    col === 0
      ? e.target.value
      : col === 1
        ? Math.max(0, Math.trunc(e.target.value))
        : e.target.value;
  row.touched = true;
  (row.edited ??= new Set()).add(col);
  if (col) delete row.amountCents;
  e.target.closest("tr").cells[3].textContent = money(line(row));
  preview();
};
$("rows").onclick = (e) => {
  if (e.target.dataset.del === undefined) return;
  const [row] = s().items.splice(Number(e.target.dataset.del), 1);
  if (row.key) s().removed.add(row.key);
  rows();
};
$("add").onclick = () => {
  const row = ["", 1, ""];
  row.touched = true;
  s().items.push(row);
  rows();
  $("rows").lastChild.querySelector("input").focus();
};
function render() {
  const d = s(),
    rr = kind === "reimbursement";
  $("prf").setAttribute("aria-pressed", String(!rr));
  $("reimb").setAttribute("aria-pressed", String(rr));
  $("title").textContent = rr ? "Reimbursement Form" : "Purchase Request";
  const labels = [
    rr ? "Requester Name" : "Requester (Staff Member)",
    "Position / Role",
    "Vendor / Store",
    "Date",
  ];
  if (!rr) labels.push("Vendor Address", "Budget / Center", "Shipping ($)");
  $("fields").innerHTML = labels
    .map((label, i) => {
      const input =
        i === 5
          ? '<select data-i="5">' +
            ["Operating", "SGF: General Fund"]
              .map(
                (v) =>
                  `<option ${v === d.details[i] ? "selected" : ""}>${v}</option>`,
              )
              .join("") +
            "</select>"
          : `<input data-i="${i}" type="${i === 3 ? "date" : i === 6 ? "number" : "text"}" ${i === 6 ? 'step=".01" min="0"' : ""} ${rr && i === 1 ? 'placeholder="Teacher, Staff, Coach, etc."' : ""} value="${esc(i === 6 ? d.shipping : d.details[i])}">`;
      return "<label>" + label + input + "</label>";
    })
    .join("");
  $("extra").hidden = $("signature").hidden = !rr;
  $("inclusive").checked = d.inclusive;
  $("tax").value = d.tax;
  $("tax").disabled = d.inclusive;
  $("includedNote").textContent = d.includedTax
    ? "Receipt tax already included in item amounts: " + money(d.includedTax)
    : "";
  $("sample").disabled =
    d.items.some((r) => r.touched || r[0] || r[2]) ||
    d.files.length > 0 ||
    d.dirty.size > 0;
  files();
  rows();
}
$("sample").onclick = () => {
  const d = s();
  if (d.dirty.size || d.items.some((r) => r.touched || r[0]) || d.files.length)
    return;
  d.details.splice(
    0,
    3,
    "Jordan Rivera",
    "Office coordinator",
    "Classroom Supply Co.",
  );
  d.items = [
    ["Copy paper", 4, 6.75],
    ["Dry erase markers", 3, 8.5],
    ["Pocket folders", 12, 1.25],
  ];
  render();
};
$("fields").oninput = (e) => {
  const i = e.target.dataset.i;
  if (i === "6") {
    s().shipping = e.target.value;
    s().dirty.add("shipping");
  } else {
    s().details[i] = e.target.value;
    s().dirty.add(i);
  }
  preview();
};
$("inclusive").onchange = (e) => {
  s().inclusive = e.target.checked;
  $("tax").disabled = e.target.checked;
  preview();
};
$("tax").oninput = (e) => {
  s().tax = e.target.value;
  s().dirty.add("tax");
  preview();
};
function switchTab(next) {
  if (next === kind) return;
  history.pushState(null, "", "/forms/" + next);
  kind = next;
  render();
}
$("prf").onclick = () => switchTab("prf");
$("reimb").onclick = () => switchTab("reimbursement");
window.onpopstate = () => {
  kind = route();
  render();
};
$("prev").onclick = () => {
  s().page--;
  preview();
};
$("next").onclick = () => {
  s().page++;
  preview();
};
const pad = $("pad"),
  ctx = pad.getContext("2d");
let drawing = false;
function point(e) {
  const r = pad.getBoundingClientRect();
  return [
    ((e.clientX - r.left) * 700) / r.width,
    ((e.clientY - r.top) * 100) / r.height,
  ];
}
pad.onpointerdown = (e) => {
  drawing = true;
  pad.setPointerCapture(e.pointerId);
  ctx.beginPath();
  ctx.moveTo(...point(e));
};
pad.onpointermove = (e) => {
  if (drawing) {
    ctx.lineTo(...point(e));
    ctx.lineWidth = 2;
    ctx.stroke();
    s().sig = pad.toDataURL();
    preview();
  }
};
pad.onpointerup = pad.onpointercancel = () => {
  drawing = false;
  s().sig = pad.toDataURL();
  preview();
};
$("clear").onclick = () => {
  ctx.clearRect(0, 0, 700, 100);
  s().sig = "";
  preview();
};
async function download() {
  if ($("generate").disabled) return;
  building = true;
  $("generate").disabled = true;
  try {
    const d = s(),
      snapshot = {
        ...d,
        details: [...d.details],
        items: d.items.map((r) => Object.assign([...r], r)),
        files: [...d.files],
      };
    const bytes = await FormdeskPdf.buildPdfBytes(snapshot),
      url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download =
      (d.kind === "prf" ? "PRF" : "Reimbursement") +
      "_" +
      (snapshot.details[3] || today()) +
      ".pdf";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    toast("Could not generate PDF. " + error.message);
  } finally {
    building = false;
    files();
  }
}
const usageStatus = (async () => {
  try {
    const response = await fetch("https://prf-app.vercel.app/api/usage-status", {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    return response.ok && (await response.json())?.gateRequired === true;
  } catch {
    return false;
  }
})();

$("generate").onclick = async () => {
  if (unlocked) return download();
  const required = await Promise.race([
    usageStatus,
    new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
  ]);
  if (!required) return download();
  if ($("generate").disabled || $("gate").open) return;
  $("error").hidden = true;
  $("gate").showModal();
};
$("cancel").onclick = () => $("gate").close();
$("gate").onclose = () => ($("code").value = "");
$("unlock").onsubmit = async (e) => {
  e.preventDefault();
  const val = $("code").value;
  const ok = await window.FormPasscode.checkPasscode(val);
  if (!$("gate").open || $("code").value !== val) return;
  if (!ok) {
    $("error").hidden = false;
    $("code").select();
    return;
  }
  unlocked = true;
  $("gate").close();
  await download();
};
render();
