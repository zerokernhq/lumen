const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("command filtering, long sidebar entries and overflow tabs", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-navigator-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const name = "reallyLongWorkspaceConfigurationIdentifierForTesting";
  for (let n = 0; n < 6; n++)
    fs.writeFileSync(
      path.join(root, name + n + ".js"),
      "function " + name + n + "() {}\n",
    );
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", root, async ({ address }) => {
    const p = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    p.setDefaultTimeout(3000);
    await p.goto(address + "/?path=" + name + "0.js");
    const symbol = p.locator("#symbols button").first();
    await symbol.waitFor();
    await t.test(
      "outline keeps long names and line numbers on one row",
      async () => {
        assert.ok((await symbol.boundingBox()).height <= 36);
        assert.equal(await symbol.getAttribute("data-number"), "1");
      },
    );
    await t.test(
      "keyboard filtering runs the matching command and resets on reopen",
      async () => {
        await p.keyboard.press("Control+k");
        const query = p.getByRole("searchbox", { name: "Filter commands" });
        await query.fill("missing action");
        await p.getByText("No matching commands").waitFor();
        await query.fill("line go");
        assert.equal(await p.locator("#commandList button:visible").count(), 1);
        await query.press("Enter");
        await p.getByLabel("Line number", { exact: true }).waitFor();
        await p.keyboard.press("Escape");
        await p.keyboard.press("Control+k");
        assert.equal(await query.inputValue(), "");
        await query.press("ArrowDown");
        assert.ok(await p.locator("#commandList button:focus").count());
        await p.keyboard.press("Escape");
      },
    );
    await t.test(
      "mouse opening focuses the filter and arrow navigation allows corrections",
      async () => {
        await p.click("#menuBtn");
        await p.locator("#commandQuery:focus").waitFor();
        await p.keyboard.type("wr");
        await p.keyboard.press("ArrowDown");
        await p.keyboard.press("Backspace");
        assert.equal(await p.inputValue("#commandQuery"), "w");
        await p.keyboard.press("Control+k");
      },
    );
    await t.test(
      "vertical wheel navigates a horizontal tab strip",
      async () => {
        for (let i = 1; i < 6; i++) {
          const title = name + i + ".js";
          await p.locator('#tree button[title="' + title + '"]').click();
          await p
            .locator('#tabs [aria-current] button[title="' + title + '"]')
            .waitFor();
        }
        const tabs = p.locator("#tabs");
        await tabs.hover();
        await tabs.evaluate((el) => (el.scrollLeft = 0));
        await p.mouse.wheel(0, 144);
        await p.waitForFunction(
          () => document.querySelector("#tabs").scrollLeft > 0,
        );
        assert.equal(
          await p.locator("#viewer").evaluate((el) => el.scrollTop),
          0,
        );
      },
    );
    await t.test(
      "landscape theme picker stays visible when focused",
      async () => {
        await p.setViewportSize({ width: 667, height: 320 });
        await p.locator("html.compactDialogs").waitFor();
        await p.click("#menuBtn");
        const theme = p.locator("#themeSelect");
        await theme.focus();
        assert.equal(
          await p.evaluate(() => document.activeElement.id),
          "themeSelect",
        );
        assert.ok(await theme.isVisible());
        await theme.selectOption("pine");
        assert.equal(await theme.inputValue(), "pine");
        await p.fill("#commandQuery", "wrap");
        await p.evaluate(() => {
          Object.defineProperty(visualViewport, "height", { value: 224 });
          visualViewport.dispatchEvent(new Event("resize"));
        });
        const wrap = p
          .locator("#commandList")
          .getByRole("button", { name: "Wrap long lines" });
        await wrap.click({ trial: true });
        const box = await wrap.boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= 224);
      },
    );
  });
});
