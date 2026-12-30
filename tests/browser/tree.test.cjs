const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("Files folder disclosure", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-tree-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "main.blood"), "pub fn main() {}\n");
  fs.mkdirSync(path.join(root, "src"));
  for (let n = 0; n < 405; n++)
    fs.writeFileSync(path.join(root, "src", n + ".txt"), "text");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", root, async ({ address }) => {
    for (const phone of [false, true]) {
      await t.test(phone ? "touch" : "keyboard", async (t) => {
        const page = await browser.newPage(
          phone
            ? {
                viewport: { width: 390, height: 844 },
                isMobile: true,
                hasTouch: true,
              }
            : {},
        );
        t.after(() => page.close());
        page.setDefaultTimeout(4000);
        await page.goto(address + "/?path=main.blood");
        await page.locator("#rows code").first().waitFor();
        if (phone) await page.tap("#browse");
        const summary = page.locator("#tree summary");
        await summary.waitFor();
        const children = page.locator("#tree details button");
        assert.equal(await children.count(), 0);
        const toggle = () => (phone ? summary.tap() : summary.press("Enter"));
        const height = () =>
          summary.evaluate((s) => s.parentElement.offsetHeight);
        const closed = await height();
        await toggle();
        await children.first().waitFor({ state: "attached" });
        assert.equal(await children.count(), 401);
        const opened = await summary.evaluate(
          (s) => s.offsetHeight + s.nextElementSibling.scrollHeight,
        );
        const waitOpen = () =>
          page.waitForFunction(
            (height) =>
              document.querySelector("#tree details").offsetHeight === height,
            opened,
          );
        await waitOpen();
        // Reverse the transition as soon as the folder begins to shrink.
        const reversal = await summary.evaluate(async (s) => {
          const folder = s.parentElement;
          const start = folder.offsetHeight;
          s.click();
          const deadline = performance.now() + 1000;
          while (folder.offsetHeight === start && performance.now() < deadline)
            await new Promise(requestAnimationFrame);
          const during = folder.offsetHeight;
          s.click();
          return [during, folder.offsetHeight];
        });
        assert.ok(reversal[0] > closed && reversal[0] < opened);
        assert.equal(reversal[1], reversal[0]);
        await waitOpen();
        await page.emulateMedia({ reducedMotion: "reduce" });
        await toggle();
        assert.equal(await height(), closed);
        assert.equal(
          await summary.evaluate(
            (s) => s.parentElement.getAnimations({ subtree: true }).length,
          ),
          0,
        );
        if (phone) {
          for (const selector of ["#tree summary", "#browse", "#filter"]) {
            assert.equal(
              await page
                .locator(selector)
                .evaluate((n) => getComputedStyle(n).webkitTapHighlightColor),
              "rgba(0, 0, 0, 0)",
            );
          }
        } else {
          await summary.press("ArrowRight");
          await summary.press("ArrowDown");
          assert.ok(
            await children
              .first()
              .evaluate((el) => el.matches(":focus-visible")),
          );
          await page.keyboard.press("ArrowLeft");
          assert.ok(
            await summary.evaluate((el) => el.matches(":focus-visible")),
          );
          await page.keyboard.press("ArrowLeft");
          assert.equal(await height(), closed);
        }
      });
    }
  });
});
