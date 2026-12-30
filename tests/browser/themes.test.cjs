const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("themes stay legible and follow the reader into Projects", async (t) => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer(
    "./lumen",
    "web",
    async ({ address }) => {
      const page = await browser.newPage({
        viewport: { width: 360, height: 640 },
        hasTouch: true,
      });
      page.setDefaultTimeout(5000);
      await page.goto(address + "/?project=.&path=reader.js");
      await page.click("#menuBtn");
      const picker = page.getByRole("combobox", { name: "Theme" });
      await picker.waitFor();
      const choices = await picker
        .locator("option")
        .evaluateAll((nodes) => nodes.map((n) => n.value));
      assert.equal(choices.length, 15);
      const backgrounds = new Set();
      for (const value of choices) {
        await picker.selectOption(value);
        if (value === "system") continue;
        const { background, ratio } = await page.evaluate(() => {
          const style = getComputedStyle(document.documentElement);
          function luminance(key) {
            const color = style.getPropertyValue("--" + key).trim();
            const [r, g, b] = (
              color.length === 4 ? color.replace(/[0-9a-f]/gi, "$&$&") : color
            )
              .slice(1)
              .match(/.{1,2}/g)
              .map((hex) => {
                const n = parseInt(hex, 16) / 255;
                return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
              });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          }
          const ratio = Math.min(
            ...[
              "fg",
              "muted",
              "accent",
              "gold",
              "violet",
              "sky",
              "green",
              "red",
            ].flatMap((fg) =>
              ["bg", "soft"].map((bg) => {
                const a = luminance(fg),
                  b = luminance(bg);
                return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
              }),
            ),
          );
          return {
            ratio,
            background: getComputedStyle(document.body).backgroundColor,
          };
        });
        assert.ok(ratio >= 4.5, value + " contrast " + ratio);
        backgrounds.add(background);
      }
      assert.equal(backgrounds.size, 14);
      await picker.selectOption("fjord");
      const bg = () =>
        page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      const chosen = await bg();
      await page.goto(address);
      await page.waitForSelector("#projectPath");
      assert.equal(await bg(), chosen);
      await page.click("#current");
      await page.keyboard.press("Control+k");
      await picker.waitFor();
      assert.equal(await picker.inputValue(), "fjord");
      await picker.press("Home");
      assert.equal(await picker.inputValue(), "system");
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForSelector("html.light");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForSelector("html:not(.light)");
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
    },
    ["--workbench"],
  );
});
