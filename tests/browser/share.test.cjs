const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

test("shared read-only link on a phone, with a second anonymous tab", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-shared-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(root, "source.js"),
    "const first = 1;\n// example query\n",
  );
  const child = spawn("./lumen", [
    root,
    "--share=127.0.0.1",
    "--port=0",
    "--no-open",
  ]);
  t.after(() => child.kill());
  const address = new URL(
    (await once(child.stdout, "data"))[0].toString().trim(),
  );
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const leaked = [];
  page.on("request", (r) => {
    if (r.url().includes(address.hash.slice(8))) leaked.push(r.resourceType());
  });
  await page.goto(address.href);
  const source = page
    .locator("#rows code")
    .filter({ hasText: "example query" });
  await source.waitFor();
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(await page.locator("#editBtn").isVisible(), false);
  await page.reload();
  await source.waitFor();
  await page.click("#workspaceSearch");
  await page.fill("#workspaceQuery", "example query");
  await page
    .locator("#results button")
    .filter({ hasText: "source.js" })
    .first()
    .waitFor();
  assert.deepEqual(leaked, []);
  const anon = await context.newPage();
  anon.setDefaultTimeout(4500);
  await anon.goto(address.origin + "/?path=source.js");
  await anon
    .getByText("Open the private link from the Lumen terminal.")
    .waitFor();
  assert.equal(await anon.locator("#rows code").count(), 0);
});
