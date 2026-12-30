const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");

test("review actions only prepare commands for terminal confirmation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-remote-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      });
      page.setDefaultTimeout(4000);
      const url = "https://github.com/example/library/pull/117";
      const writes = [];
      page.on("request", (r) => {
        if (r.method() === "POST" || r.method() === "PUT") writes.push(r.url());
      });
      await page.route(
        "https://api.github.com/repos/example/library/pulls/117",
        (r) =>
          r.fulfill({
            headers: { "Access-Control-Allow-Origin": "*" },
            body:
              r.request().headers().accept === "application/vnd.github.diff"
                ? "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n"
                : JSON.stringify({ title: "Review changes" }),
          }),
      );
      await page.goto(
        address + "/?project=.&review=" + encodeURIComponent(url),
      );
      await page.locator(".ld-add").first().waitFor();
      await page.click("#outlineBtn");
      await page.getByRole("button", { name: "Review in terminal" }).click();
      const body = page.locator("#body");
      await body.getByText("Squash and merge", { exact: true }).click();
      const text = await body.textContent();
      await body.getByRole("button", { name: "Copy command" }).waitFor();
      assert.ok(text.includes("lumen --approve " + url));
      assert.ok(text.includes("lumen --squash " + url));
      assert.equal(text.includes("--confirm="), false);
      assert.ok(await body.evaluate((n) => n.scrollWidth <= n.clientWidth));
      assert.deepEqual(writes, []);
    },
    ["--workbench"],
  );
});

test("refuse a GitHub patch if its head changes during download", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-head-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(3000);
      let sha = "a".repeat(40);
      await page.route(
        "https://api.github.com/repos/example/library/pulls/117",
        (route) => {
          const diff =
            route.request().headers().accept === "application/vnd.github.diff";
          if (diff) sha = "b".repeat(40);
          return route.fulfill({
            headers: { "Access-Control-Allow-Origin": "*" },
            body: diff
              ? "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n"
              : JSON.stringify({ title: "Example", head: { sha } }),
          });
        },
      );
      await page.goto(address + "/?project=.");
      await page.click("#gitBtn");
      await page.click("#linkBtn");
      await page
        .getByLabel("Review URL")
        .fill("https://github.com/example/library/pull/117");
      await page.getByRole("button", { name: "Open diff" }).click();
      await page
        .locator("#body [role=alert]")
        .filter({ hasText: "Review changed" })
        .waitFor();
      assert.equal(await page.locator(".ld-add").count(), 0);
    },
    ["--workbench"],
  );
});
