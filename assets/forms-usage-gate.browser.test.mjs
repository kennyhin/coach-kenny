import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, openSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = String.raw`
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

def check_download(page, action, kind):
    with page.expect_download() as event:
        action()
    download = event.value
    assert download.suggested_filename.startswith("PRF_" if kind == "prf" else "Reimbursement_")
    assert Path(download.path()).read_bytes().startswith(b"%PDF-")

def exercise(browser, origin, kind, status):
    page = browser.new_page(accept_downloads=True)
    try:
        def usage(route):
            assert route.request.method == "GET"
            if status == "error":
                route.fulfill(status=500, body="")
            else:
                route.fulfill(json={"gateRequired": status == "gated"})
        page.route("https://prf-app.vercel.app/api/usage-status**", usage)
        page.add_init_script("""window.gateOpens = 0;
          const show = HTMLDialogElement.prototype.showModal;
          HTMLDialogElement.prototype.showModal = function() {
            if (this.id === 'gate') window.gateOpens++;
            return show.call(this);
          };""")
        downloads = []
        page.on("download", lambda d: downloads.append(d))
        page.goto(f"{origin}/forms/{kind}")
        page.get_by_role("button", name="Load sample").click()
        generate = page.get_by_role("button", name="Generate Official PDF")
        if status != "gated":
            check_download(page, generate.click, kind)
            assert page.evaluate("window.gateOpens") == 0
            return
        generate.click()
        gate = page.locator("#gate")
        expect(gate.get_by_role("heading", name="Please enter passcode", exact=True)).to_be_visible()
        expect(gate.get_by_text("Subscription starts at $5 a month.", exact=True)).to_be_visible()
        code = gate.locator("#code")
        code.fill("incorrect")
        code.press("Enter")
        expect(gate.get_by_text("Incorrect passcode. Please try again.", exact=True)).to_be_visible()
        assert not downloads
        secret = os.environ.get("FORMS_TEST_PASSCODE")
        if secret:
            code.fill(secret)
            check_download(page, lambda: code.press("Enter"), kind)
            expect(gate).to_be_hidden()
            check_download(page, generate.click, kind)
            assert page.evaluate("window.gateOpens") == 1
    finally:
        page.close()

with ThreadingHTTPServer(("127.0.0.1", 0), SimpleHTTPRequestHandler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome")
        for kind in ("prf", "reimbursement"):
            for status in ("free", "error", "gated"):
                exercise(browser, f"http://127.0.0.1:{server.server_port}", kind, status)
        browser.close()
`;

test("usage status controls official PDF downloads on both forms", () => {
  const dir = mkdtempSync(join(tmpdir(), "forms-usage-test-"));
  const runner = join(dir, "browser.py");
  const log = join(dir, "browser.log");
  const fd = openSync(log, "w");
  try {
    writeFileSync(runner, script);
    const result = spawnSync("python3", [runner], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      stdio: ["ignore", fd, fd],
      timeout: 180000,
    });
    if (result.error) throw result.error;
    const diagnostic = readFileSync(log, "utf8");
    const secret = process.env.FORMS_TEST_PASSCODE;
    assert.equal(result.status, 0, secret ? diagnostic.replaceAll(secret, "[redacted]") : diagnostic);
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
});
