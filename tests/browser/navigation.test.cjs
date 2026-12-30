const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("reader navigation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-nav-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["one.js", "two.js", "three.js"]) {
    fs.writeFileSync(
      path.join(root, name),
      ("// " + name + " " + "x".repeat(160) + "\n").repeat(500),
    );
  }
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", root, async ({ address }) => {
    await t.test(
      "file history is scoped, restores both axes and drops stale forward entries",
      async () => {
        const p = await browser.newPage();
        p.setDefaultTimeout(3500);
        const ready = (name) =>
          p.locator("#rows code").filter({ hasText: name }).first().waitFor();
        const open = async (name) => {
          await p
            .locator('#tree button[title="' + name + '"]')
            .first()
            .click();
          await ready(name);
        };
        const start = address + "/?path=one.js&line=121";
        await p.goto(address + "/logo.svg");
        await p.goto(start);
        await ready("one.js");
        assert.ok(await p.isDisabled("#back"));
        assert.ok(await p.isDisabled("#forward"));
        await p.keyboard.press("Alt+ArrowLeft");
        assert.equal(p.url(), start);
        await p.locator("#viewer").evaluate((v) => v.scrollTo(143, 4820));
        await open("two.js");
        assert.match(await p.getAttribute("#back", "title"), /one\.js/);
        await open("two.js");
        await p.keyboard.press("Alt+ArrowLeft");
        await ready("one.js");
        assert.equal(p.url(), start);
        assert.deepEqual(
          await p
            .locator("#viewer")
            .evaluate((v) => [v.scrollLeft, v.scrollTop]),
          [143, 4820],
        );
        assert.ok(await p.isDisabled("#back"));
        await p.keyboard.press("Alt+ArrowRight");
        await ready("two.js");
        await p.click("#back");
        await ready("one.js");
        await open("three.js");
        assert.ok(await p.isDisabled("#forward"));
        await p.goBack();
        await ready("one.js");
        await p.click("#forward");
        await ready("three.js");
        await p.keyboard.press("Alt+[");
        await ready("two.js");
        await p.keyboard.press("Alt+]");
        await ready("three.js");
        for (const width of [1024, 1001, 800, 721]) {
          await p.setViewportSize({ width, height: 768 });
          assert.ok(
            await p
              .locator("#quick")
              .evaluate((el) => el.scrollWidth <= el.clientWidth),
            "Quick open clipped at " + width,
          );
        }
      },
    );
    await t.test(
      "the logo toggles the sidebar and phone menus offer file history",
      async () => {
        const p = await browser.newPage({
          viewport: { width: 320, height: 568 },
          hasTouch: true,
          isMobile: true,
        });
        p.setDefaultTimeout(3500);
        await p.goto(address + "/?path=one.js");
        await p.locator("#rows code").first().waitFor();
        const toggle = p.locator("#filesBtn");
        assert.equal(await toggle.getAttribute("aria-controls"), "files");
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        await p.tap("header .logo");
        assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        await toggle.tap();
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        await toggle.tap();
        await p.locator('#tree button[title="two.js"]').first().tap();
        await p
          .locator("#rows code")
          .filter({ hasText: "two.js" })
          .first()
          .waitFor();
        await p.tap("#menuBtn");
        await p
          .locator("#commandList button")
          .filter({ hasText: "Go back" })
          .tap();
        await p
          .locator("#rows code")
          .filter({ hasText: "one.js" })
          .first()
          .waitFor();
        assert.ok(
          await p.evaluate(
            () => document.documentElement.scrollWidth === innerWidth,
          ),
        );
      },
    );
  });
});
