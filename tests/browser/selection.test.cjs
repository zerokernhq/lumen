const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");

test("copy and comment on source selections", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-selection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = [
    "// heading",
    "let value = 42;",
    "",
    "  return value;",
    "// end",
  ];
  fs.writeFileSync(
    path.join(dir, "app.js"),
    source.join("\n") + "\n// more\n".repeat(5000),
  );
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer(
    "./lumen",
    dir,
    async ({ address }) => {
      for (const phone of [false, true]) {
        const page = await browser.newPage({
          viewport: { width: phone ? 320 : 1001, height: phone ? 568 : 800 },
          hasTouch: phone,
          isMobile: phone,
          permissions: ["clipboard-read", "clipboard-write"],
        });
        page.setDefaultTimeout(3500);
        const row = (i) => page.locator('#rows [data-index="' + i + '"]');
        const bar = page.locator("#sourceActions");
        await page.goto(address + "/?path=app.js");
        await row(1).locator("code").waitFor();
        await page.evaluate(() => {
          const code = document.querySelectorAll("#rows code");
          getSelection().setBaseAndExtent(
            code[3].lastChild,
            4,
            code[1].querySelector(".kw").firstChild,
            1,
          );
        });
        await bar.waitFor();
        await page.keyboard.press("Control+c");
        const text = "et value = 42;\n\n  return val";
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          text,
        );
        await bar.getByText("Copy", { exact: true }).click();
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          text,
        );
        assert.ok(
          await page
            .locator("#tools")
            .evaluate((e) => e.scrollWidth <= e.clientWidth),
        );
        if (phone) await page.tap("#noteBtn");
        else await page.keyboard.press("Alt+n");
        await page.locator(".noteLocation b").waitFor();
        assert.equal(await page.textContent(".noteLocation b"), "L2–4");
        await page.fill("#dialog textarea", "selected block");
        await page.getByRole("button", { name: "Save note" }).click();
        await page.reload();
        await row(1).locator(".annotated").waitFor();
        await row(1).locator("button").click();
        assert.equal(await page.textContent(".noteLocation b"), "L2–4");
        assert.equal(
          await page.inputValue("#dialog textarea"),
          "selected block",
        );
        await page.keyboard.press("Escape");
        await page.locator("#dialog").waitFor({ state: "hidden" });
        if (phone) {
          await row(2).locator("button").tap();
          await row(4).locator("button").tap();
        } else {
          await row(2).locator("button").click();
          await page.keyboard.press("Shift+ArrowDown");
          await page.keyboard.press("Shift+ArrowDown");
        }
        await bar.getByText("L3–5").waitFor();
        await bar.getByText("Copy", { exact: true }).click();
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          source.slice(2).join("\n"),
        );
        if (phone) {
          await page.evaluate(() =>
            Object.defineProperty(navigator, "clipboard", { value: undefined }),
          );
          await bar.getByText("Copy", { exact: true }).tap();
          const manual = page.getByRole("textbox", { name: "Selected code" });
          await manual.waitFor();
          assert.equal(await manual.inputValue(), source.slice(2).join("\n"));
          assert.ok(
            await manual.evaluate(
              (e) =>
                e.readOnly &&
                e.selectionStart === 0 &&
                e.selectionEnd === e.value.length,
            ),
          );
          await page.tap("#dismiss");
        }
        await page.keyboard.press("Escape");
        await bar.waitFor({ state: "hidden" });
        if (!phone) {
          await row(0).locator("button").click();
          await page
            .locator("#viewer")
            .evaluate((el) => (el.scrollTop = el.scrollHeight));
          await row(10003)
            .locator("button")
            .click({ modifiers: ["Shift"] });
          await bar.getByText("L1–10004").waitFor();
          assert.ok((await page.locator("#rows .line").count()) < 85);
          await page.keyboard.press("Control+c");
          const copied = await page.evaluate(() =>
            navigator.clipboard.readText(),
          );
          assert.ok(copied.startsWith(source.join("\n")));
          assert.equal(copied.split("\n").length, 10004);
        }
        await page.close();
      }
    },
    ["--edit"],
  );
});
