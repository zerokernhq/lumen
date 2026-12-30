const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");

test("large unified changes keep the last line and cross-page notes reachable", async (t) => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(3000);
  await page.setContent(
    '<div id="fixDiff" style="width:320px; height:480px; overflow:auto"></div>',
  );
  for (const file of ["reader.css", "diff.css"])
    await page.addStyleTag({ path: path.join(__dirname, "../../web", file) });
  await page.addScriptTag({ path: path.join(__dirname, "../../web/diff.js") });
  const btn = (name) => page.getByRole("button", { name, exact: true });
  await page.evaluate(() => {
    const note = (n, context) => (window.note = [n, context]);
    const text =
      "@@ -1,1 +1,240 @@\n-old\n" +
      "+new\n".repeat(240) +
      "@@ -2,0 +241,1000000 @@\n" +
      "+x\n".repeat(999999) +
      "+end\n";
    renderDiff(
      document.querySelector("#fixDiff"),
      text,
      "demo",
      note,
      "Note ",
      note,
    );
  });
  await btn("Last page").click();
  await btn("Note 1000240").click();
  assert.deepEqual(await page.evaluate(() => window.note), [
    1000240,
    [
      [1000240, "end"],
      [1000239, "x"],
    ],
  ]);
  assert.ok((await page.locator(".ld-row").count()) <= 240);
  assert.ok(
    await page
      .locator("#fixDiff")
      .evaluate((n) => n.scrollWidth <= n.clientWidth),
  );
  const field = page.getByLabel("Page number");
  await field.fill("2");
  await field.press("Enter");
  await btn("Note 239").click();
  assert.deepEqual(await page.evaluate(() => window.note), [
    239,
    [
      [239, "new"],
      [238, "new"],
      [240, "new"],
    ],
  ]);
  await btn("Next hunk").click();
  assert.match(await page.locator(".ld-hunk:focus").innerText(), /241/);
  await btn("First page").click();
  await btn("Add note on removed line 1").click();
  assert.deepEqual(await page.evaluate(() => window.note), [1, [[1, "old"]]]);
});
