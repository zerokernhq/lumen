const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("workspace panels show copyable commands without running them", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-panels-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "index.js"), "const value = 9;");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", root, async ({ address }) => {
    for (const [platform, width] of [
      ["Windows", 1210],
      ["Linux", 320],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height: 660 },
        hasTouch: width === 320,
        isMobile: width === 320,
      });
      page.setDefaultTimeout(6000);
      await page.addInitScript((platform) => {
        Object.defineProperty(navigator, "userAgentData", {
          value: { platform },
        });
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (value) => {
              window.copied = value;
            },
          },
        });
      }, platform);
      await page.goto(address + "/?path=index.js");
      await page.locator("#rows code").first().waitFor();
      await page.click("#notesBtn");
      await page.getByText("Connect a coding agent").click();
      const copy = async (label) => {
        await page
          .getByRole("button", {
            name: "Copy " + label + " command",
            exact: true,
          })
          .click();
        return await page.evaluate(() => window.copied);
      };
      const command = await copy("Codex");
      assert.ok(command.includes("lumen . --edit --agent=codex"));
      assert.ok(
        command.includes(
          platform === "Windows" ? "codex.exe" : "command -v codex",
        ),
      );
      assert.equal(
        await page
          .locator("#results")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
        0,
      );
      await page.click("#gitBtn");
      assert.equal(await copy("Git"), "lumen . --git");
      await page.click("#linkBtn");
      const url = page.getByLabel("Review URL");
      await page.getByText("Private repository?").click();
      const link = "https://github.com/org/repo/pull/1234";
      await url.fill(link + "?token=hidden#note");
      assert.equal(await copy("GitHub"), "lumen . --pr=" + link);
      await url.fill("https://gitlab.com/group/team/repo/-/merge_requests/8");
      assert.equal(
        await copy("GitLab"),
        "lumen . --mr=https://gitlab.com/group/team/repo/-/merge_requests/8",
      );
      await url.fill("https://github.com/org/repo/pull/7;echo");
      assert.equal(await copy("GitHub"), "lumen . --pr=GITHUB_URL");
      assert.equal(
        await page
          .locator("#body")
          .evaluate((el) => el.scrollWidth - el.clientWidth),
        0,
      );
      await page.evaluate(() => {
        navigator.clipboard.writeText = async () => {
          throw Error("Denied");
        };
      });
      await copy("GitLab");
      assert.equal(
        await page.evaluate(() => getSelection().toString()),
        "lumen . --mr=GITLAB_URL",
      );
      await page.keyboard.press("Escape");
      await page.click("#workspaceSearch");
      await page.fill("#workspaceQuery", "VALUE");
      await page.press("#workspaceQuery", "Enter");
      await page.getByText("1 match · 1 file").waitFor();
      assert.equal(
        await page.locator(".workspaceHits mark").textContent(),
        "value",
      );
      await page.close();
    }
  });
});
