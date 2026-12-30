const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
test("workbench scopes files, search, notes, history and writes to the selected project", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lu-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ["alpha", "beta repo", "web/équipe"]) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    fs.writeFileSync(path.join(root, name, "app.js"), "// " + name + "\n");
  }
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const btn = (name) => page.getByRole("button", { name, exact: true });
      await page.goto(address);
      await page.fill("#projectPath", "be");
      await page
        .getByRole("link", { name: "beta repo", exact: true })
        .waitFor();
      await page.keyboard.press("Tab");
      assert.equal(await page.inputValue("#projectPath"), "beta repo/");
      await page.keyboard.press("Enter");
      const code = page.locator("#rows code").first();
      await code.filter({ hasText: "beta repo" }).waitFor();
      await page.reload();
      await code.filter({ hasText: "beta repo" }).waitFor();
      await page.click("#noteBtn");
      await page.fill("#body textarea", "private draft");
      await btn("Save note").click();
      await page.click("#workspaceSearch");
      await page.fill("#workspaceQuery", "beta repo");
      await page
        .locator("#results button")
        .filter({ hasText: "app.js" })
        .first()
        .waitFor();
      await page.click("#editBtn");
      await page.fill("#draft", "// edited\n");
      await page.click("#saveBtn");
      await code.filter({ hasText: "edited" }).waitFor();
      assert.equal(
        fs.readFileSync(path.join(root, "beta repo/app.js"), "utf8"),
        "// edited\n",
      );
      assert.equal(
        fs.readFileSync(path.join(root, "alpha/app.js"), "utf8"),
        "// alpha\n",
      );
      await page.getByRole("link", { name: "Projects", exact: true }).click();
      await btn("Pin beta repo").click();
      await page.reload();
      await btn("Unpin beta repo").waitFor();
      await page.getByRole("link", { name: "alpha", exact: true }).click();
      await code.filter({ hasText: "alpha" }).waitFor();
      assert.equal(await page.locator(".annotated").count(), 0);
      await page.goto(address);
      await btn("Forget alpha").click();
      await page.reload();
      assert.equal(await btn("Forget alpha").count(), 0);
      await page.setViewportSize({ width: 320, height: 660 });
      await btn("Browse web").click();
      await page.getByRole("link", { name: "équipe", exact: true }).waitFor();
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth === innerWidth,
        ),
      );
      await page.getByRole("link", { name: "équipe", exact: true }).click();
      await code.filter({ hasText: "équipe" }).waitFor();
      assert.deepEqual(errors, []);
    },
    ["--workbench", "--edit"],
  );
});
