const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("language tools jump to definitions and inspect references", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-lsp-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(root, "main.c"),
    "int inc(int n) {return n+1;}\nint main() {return inc(1);}\n",
  );
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  if (!process.env.TEST_CLANGD) {
    await page.route("**/api/lsp", (route) => {
      const { op } = route.request().postDataJSON();
      const loc = (line) => ({
        uri: "file:///base/main.c",
        range: { start: { line, character: 4 } },
      });
      return route.fulfill({
        json: {
          root: "file:///base/",
          result: op === "definition" ? loc(0) : [loc(0), loc(1)],
          diagnostics: [],
        },
      });
    });
  } else process.env.LUMEN_LSP = process.env.TEST_CLANGD;
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      await page.goto(address + "/?path=main.c&line=2");
      const symbol = page.locator('#rows [data-index="1"] code');
      await symbol.waitFor();
      await page.waitForFunction(() => window.lspActions);
      await symbol.evaluate((code) => {
        const w = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        while (w.nextNode()) {
          const offset = w.currentNode.textContent.indexOf("inc");
          if (offset !== -1) {
            getSelection().collapse(w.currentNode, offset + 1);
            return;
          }
        }
        throw Error("identifier absent");
      });
      await page.keyboard.press("F12");
      await page.locator('#rows [data-index="0"].active').waitFor();
      await page.setViewportSize({ width: 360, height: 780 });
      await page.click("#menuBtn");
      await page.getByRole("button", { name: /^Find references/ }).click();
      await page
        .locator("#body button")
        .filter({ hasText: "main.c:2" })
        .click();
      await page.locator('#rows [data-index="1"].active').waitFor();
      assert.deepEqual(errors, []);
    },
    ["--lsp"],
  );
});
