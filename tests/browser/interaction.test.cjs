const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("workspace controls", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-controls-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "main.blood"), "pub fn main() {}\n");
  fs.writeFileSync(path.join(root, "other.blood"), "pub fn other() {}\n");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", root, async ({ address }) => {
    for (const phone of [false, true]) {
      await t.test(phone ? "touch phone" : "Mac desktop", async (t) => {
        const page = await browser.newPage(
          phone
            ? {
                viewport: { width: 390, height: 844 },
                isMobile: true,
                hasTouch: true,
              }
            : { viewport: { width: 1440, height: 900 } },
        );
        t.after(() => page.close());
        page.setDefaultTimeout(3000);
        if (!phone)
          await page.addInitScript(() => {
            Object.defineProperty(navigator, "platform", { value: "MacIntel" });
            Object.defineProperty(navigator, "userAgentData", {
              value: { platform: "macOS" },
            });
          });
        const press = (selector) =>
          phone ? page.tap(selector) : page.click(selector);
        const open = async () => {
          await page.goto(address + "/?path=main.blood");
          await page
            .locator("#rows code")
            .filter({ hasText: "main" })
            .waitFor();
        };
        await t.test("an active tool closes its own panel", async () => {
          await open();
          const files = page.locator("#files");
          for (const id of [
            "#workspaceSearch",
            "#gitBtn",
            "#notesBtn",
            "#browse",
          ]) {
            await press(id);
            await files.waitFor();
            assert.equal(
              await page.getAttribute(id, "aria-pressed"),
              "true",
              id,
            );
            await press(id);
            await files.waitFor({ state: "hidden" });
            assert.equal(
              await page.getAttribute(id, "aria-pressed"),
              "false",
              id,
            );
          }
        });
        await t.test(
          "menu toggles commands and shows device-appropriate shortcuts",
          async () => {
            await open();
            const commands = page.locator("#commands:popover-open");
            assert.doesNotMatch(await page.innerText("body"), /read only/i);
            assert.equal(await page.isVisible("#state"), !phone);
            await press("#menuBtn");
            await commands.waitFor();
            await commands.getByText("Read only", { exact: true }).waitFor();
            assert.match(await commands.innerText(), /Quick open/i);
            if (phone) {
              assert.equal(await commands.locator("kbd:visible").count(), 0);
              assert.doesNotMatch(await commands.innerText(), /Ctrl|Cmd|⌘/i);
            } else {
              assert.match(await page.innerText("#quick kbd:visible"), /⌘\s*P/);
              assert.match(await commands.innerText(), /⌘\s*P/);
            }
            await press("#menuBtn");
            await commands.waitFor({ state: "hidden" });
          },
        );
        await t.test("keyboard toggles and dismisses commands", async () => {
          await open();
          const commands = page.locator("#commands:popover-open");
          await page.keyboard.press("Control+k");
          await commands.waitFor();
          await page.keyboard.press("Control+k");
          await commands.waitFor({ state: "hidden" });
          await page.keyboard.press(phone ? "Control+k" : "Meta+k");
          await commands.waitFor();
          await page.keyboard.press("Escape");
          await commands.waitFor({ state: "hidden" });
        });
        if (phone)
          await t.test(
            "keep the keyboard clear of the active field and mobile actions",
            async () => {
              await open();
              await press("#workspaceSearch");
              await page.locator("#workspaceQuery").waitFor();
              await page.fill("#workspaceQuery", "other");
              assert.equal(
                await page.getAttribute("#workspaceQuery", "enterkeyhint"),
                "search",
              );
              await page.evaluate(() => {
                Object.defineProperties(visualViewport, {
                  height: { value: 365, configurable: true },
                  offsetTop: { value: 26, configurable: true },
                });
                visualViewport.dispatchEvent(new Event("resize"));
              });
              const inside = async (selector) => {
                const rect = await page.locator(selector).boundingBox();
                assert.ok(
                  rect && rect.y >= 26 && rect.y + rect.height <= 392,
                  selector + JSON.stringify(rect),
                );
              };
              await inside("#workspaceQuery");
              await inside("#menuBtn");
              await press("#workspaceSearch");
              await press("#menuBtn");
              await page
                .locator("#commandList button")
                .filter({ hasText: "Go to line" })
                .click();
              const line = page.getByLabel("Line number", { exact: true });
              await line.waitFor();
              assert.equal(await line.getAttribute("inputmode"), "numeric");
              await inside("#body input");
              await inside("#body button");
              await page.keyboard.press("Escape");
              await page.evaluate(() => {
                delete visualViewport.height;
                delete visualViewport.offsetTop;
                visualViewport.dispatchEvent(new Event("resize"));
              });
              assert.equal(
                await page.locator("body").evaluate((el) => el.clientHeight),
                844,
              );
            },
          );
        if (phone)
          await t.test(
            "landscape keyboard leaves note actions visible",
            async () => {
              await page.setViewportSize({ width: 844, height: 390 });
              await open();
              await press("#noteBtn");
              await page.fill("#body textarea", "Check mobile layout");
              await page.evaluate(() => {
                Object.defineProperty(visualViewport, "height", { value: 224 });
                visualViewport.dispatchEvent(new Event("resize"));
              });
              const save = page.getByRole("button", {
                name: "Save note",
                exact: true,
              });
              await save.waitFor();
              await page.waitForFunction(
                () =>
                  document.querySelector("#dialog").getAnimations().length ===
                  0,
              );
              const box = await save.boundingBox();
              assert.ok(box.y + box.height <= 224);
              assert.ok(
                await page
                  .locator("#body")
                  .evaluate((n) => n.scrollHeight <= n.clientHeight + 1),
              );
              await save.tap();
              await page.setViewportSize({ width: 390, height: 844 });
            },
          );
        await t.test("toggle find and ignore composition events", async () => {
          await open();
          await press("#findBtn");
          await page.locator("#find").waitFor();
          await page.locator("#find").dispatchEvent("keydown", {
            key: "k",
            code: "KeyK",
            ctrlKey: true,
            isComposing: true,
          });
          assert.equal(await page.isVisible("#commands:popover-open"), false);
          await press("#findBtn");
          await page.locator("#bar").waitFor({ state: "hidden" });
        });
        await t.test("quick open and split use a single toggle", async () => {
          await open();
          await press("#quick");
          assert.equal(
            await page.getAttribute("#quick", "aria-expanded"),
            "true",
          );
          await press("#quick");
          assert.equal(
            await page.getAttribute("#quick", "aria-expanded"),
            "false",
          );
          if (!phone) {
            await press("#splitBtn");
            await page.locator("#pin").waitFor();
            await press("#splitBtn");
            assert.ok(await page.isHidden("#pin"));
          }
        });
        if (!phone)
          await t.test(
            "a pending file switch does not flash loading text",
            async () => {
              await open();
              if (
                (await page.getAttribute("#filesBtn", "aria-expanded")) ===
                "false"
              )
                await press("#filesBtn");
              const url = "**/api/file?path=other.blood";
              let pendingText;
              await page.route(url, async (route) => {
                pendingText = await page.innerText("body");
                await route.continue();
              });
              await page
                .locator("#tree button")
                .filter({ hasText: "other.blood" })
                .click();
              await page
                .locator("#rows code")
                .filter({ hasText: "other" })
                .waitFor();
              assert.doesNotMatch(
                pendingText,
                /opening file|loading remaining lines/i,
              );
            },
          );
      });
    }
  });
});
