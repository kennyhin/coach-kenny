import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import "./form-passcode.js";
import "../forms/pdf-builder.js";

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
test("all Pages routes share the app and the legacy links resolve", () => {
  const home = read("index.html"),
    redirect = read("reimbursement.html");
  assert.equal(home.match(/<a\b[^>]*\shref="\/forms"/g)?.length, 1);
  assert.doesNotMatch(home, /href="\/forms\/(?:prf|reimbursement)\/?"/);
  assert.match(redirect, /0;url=\/forms\/reimbursement/);
  assert.match(
    redirect,
    /location\.replace\('\/forms\/reimbursement' \+ location.search \+ location.hash\)/,
  );
  for (const path of [
    "forms/index.html",
    "forms/prf/index.html",
    "forms/reimbursement/index.html",
  ]) {
    const html = read(path);
    for (const asset of [
      "/forms/app.css",
      "pdf-lib@1.17.1",
      "/assets/form-passcode.js",
      "/assets/form-pages.js",
      "/assets/page-reader.js",
      "/forms/pdf-builder.js",
      "/forms/app.js",
    ])
      assert.ok(html.includes(asset));
    const dialog = html.match(/<dialog\b[^>]*\bid="gate"[^>]*>[\s\S]*?<\/dialog>/)?.[0] ?? "";
    assert.match(dialog, /<h2[^>]*>Please enter passcode<\/h2>/);
    assert.match(dialog, /Subscription starts at \$5 a month\./);
  }
});
test("the only generate button is in the editor footer after the signature", () => {
  for (const path of [
    "forms/index.html",
    "forms/prf/index.html",
    "forms/reimbursement/index.html",
  ]) {
    const html = read(path);
    assert.equal(html.match(/\bid="generate"/g)?.length, 1, path);
    const hero = html.slice(html.indexOf('<div class="hero">'), html.indexOf('<div class="grid">'));
    assert.ok(hero.includes('id="title"'), path);
    assert.doesNotMatch(hero, /id="generate"/, path);
    assert.match(
      html,
      /id="signature"[^>]*>[^]*?<\/section>\s*<footer\b[^>]*>[^]*?<button class="primary" id="generate">[^]*?<\/footer>\s*<\/div>\s*<aside>/,
      path,
    );
  }
});
test("general finance branding and passcode hygiene", async () => {
  const source = [
    "forms/app.js",
    "forms/pdf-builder.js",
    "forms/app.css",
    "forms/index.html",
  ]
    .map(read)
    .join("\n");
  assert.doesNotMatch(
    source,
    /Sport Team|Coach Name|Send to Athletic Director/i,
  );
  for (const [, hex] of source.matchAll(/#([0-9a-f]{6})(?:[0-9a-f]{2})?\b/gi)) {
    const [r, g, b] = hex.match(/../g).map((n) => parseInt(n, 16));
    assert.ok(!(r > 1.25 * g && g > 1.3 * b && r > 150), "orange color");
  }
  for (const token of new Set(source.match(/\b\d{4,}\b/g)))
    assert.equal(
      await FormPasscode.checkPasscode(token),
      false,
      "embedded passcode",
    );
});
for (const [kind, limit] of [
  ["prf", 12],
  ["reimbursement", 10],
])
  test(kind + " sheet boundaries and final-only fields", () => {
    const items = Array.from({ length: limit + 1 }, () => ["Paper", 2, 1.25]);
    const d = { kind, items, details: [], shipping: 1, tax: 1, sig: "sample" };
    assert.deepEqual(
      FormdeskPdf.paginateRows(kind, items).map((s) => s.length),
      [limit, 1],
    );
    const sheets = [0, 1].map((i) => {
      const commands = FormdeskPdf.layout(d, i);
      const header = commands.filter((c) => c.y < 58);
      const logo = header.find((c) => c.type === "image");
      assert.equal(logo?.src, "/slam-bull.png");
      assert.ok(logo.y + logo.height < 58 - 0.75);
      assert.ok(header.some((c) => c.value === "SLAM! Nevada"));
      assert.ok(!header.some((c) => /FINANCE OFFICE/i.test(c.value)));
      return commands.map((c) => c.value ?? c.type);
    });
    for (const value of kind === "prf"
      ? ["Shipping", "Total"]
      : [
          "Total",
          "signature",
          "Requester Signature",
          "* For Official Use Only *",
          "Date Approved",
        ]) {
      assert.ok(!sheets[0].includes(value));
      assert.ok(sheets[1].includes(value));
    }
    assert.ok(sheets[0].includes("Sheet subtotal"));
  });
test("inclusive toggle preserves the stated tax and counts it once when off", () => {
  const d = {
    kind: "reimbursement",
    items: [["Paper", 3, 0.1]],
    tax: 1.27,
    inclusive: false,
  };
  assert.equal(FormdeskPdf.computeTotals(d).total, 157);
  d.inclusive = true;
  assert.equal(FormdeskPdf.computeTotals(d).total, 30);
  assert.equal(d.tax, 1.27);
  d.inclusive = false;
  assert.equal(FormdeskPdf.computeTotals(d).total, 157);
});

test("a reimbursement retry keeps edited rows and requests only the failed page", async () => {
  const { createContext, runInContext } = await import("node:vm");
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        setAttribute() {},
        getContext: () => ({
          measureText: (text) => ({ width: text.length * 6 }),
        }),
      });
    return nodes.get(id);
  };
  const calls = [];
  const context = createContext({
    FormdeskPdf,
    FormData,
    Blob,
    AbortSignal,
    URLSearchParams,
    location: { pathname: "/forms/reimbursement" },
    window: {},
    setTimeout: () => 0,
    clearTimeout() {},
    document: {
      querySelectorAll: () => [],
      getElementById: node,
      createElement: node,
      body: { classList: { toggle() {} } },
    },
    fetch: async (url, { body }) => {
      assert.equal(url, "https://prf-app.vercel.app/api/extract-reimbursement");
      assert.ok(body.get("receipt") instanceof Blob);
      const page = body.get("page");
      calls.push(page);
      if (page === "1/2" && calls.length === 1) return { ok: false };
      return {
        ok: true,
        json: async () => ({
          vendor: "Store",
          items: [{ desc: page, qty: "1", amount: "5.00" }],
          tax: "0.50",
          total_before_tax: "10.00",
          total: "10.50",
        }),
      };
    },
  });
  for (const path of [
    "assets/form-pages.js",
    "assets/page-reader.js",
    "forms/app.js",
  ])
    runInContext(read(path), context);
  await runInContext(
    `(async()=>{
    const d=s(), file={id:0,original:{name:'receipt.pdf'},units:[1,2].map(()=>({blob:new Blob(['page'])}))};
    d.files.push(file);await scan(d,file);
    const target={dataset:{r:'0',c:'0'},value:'Corrected',closest:()=>({cells:[{},{},{},{}]})};
    $('rows').oninput({target});await scan(d,file);
  })()`,
    context,
  );
  assert.deepEqual(calls, ["1/2", "2/2", "1/2"]);
  assert.equal(
    runInContext("s().items.map(r=>r[0]).join(',')", context),
    "1/2,Corrected",
  );
  assert.equal(runInContext("computeTotals(s()).total", context), 1050);
});
