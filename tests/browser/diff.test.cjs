const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

test(
  "unified diff highlights replacements, links moved blocks and opens new source lines",
  { skip: !process.env.PW },
  async (t) => {
    const browser = await require(process.env.PW).chromium.launch({
      channel: "chrome",
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(3000);
    await page.setContent(
      "<div id='preview' style='overflow:auto;height:390px;width:680px'></div>",
    );
    for (const file of ["reader.css", "diff.css"])
      await page.addStyleTag({ path: path.join(__dirname, "../../web", file) });
    await page.addScriptTag({
      path: path.join(__dirname, "../../web/diff.js"),
    });
    const render = (text) =>
      page.evaluate((patch) => {
        renderDiff(
          document.querySelector("#preview"),
          patch,
          "demo.js",
          (n) => (window.opened = n),
        );
      }, text);
    await render(
      [
        "--- a/demo.js",
        "+++ b/demo.js",
        "@@ -10,6 +10,3 @@",
        " function name() {",
        '-  return "Something broke"',
        '+  return "Somethingx broke"',
        " }",
        "-function move() {",
        "-  return 0",
        "-}",
        "@@ -30,2 +27,5 @@",
        "-<img src=x>",
        "+<img src=y>",
        " context",
        "+function move() {",
        "+  return 0",
        "+}",
      ].join("\n"),
    );
    assert.deepEqual(await page.locator(".ld-add mark").allTextContents(), [
      "x",
      "y",
    ]);
    assert.equal(await page.locator("img").count(), 0);
    await page
      .getByRole("button", { name: "Open line 11", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.opened), 11);
    await page.getByRole("button", { name: "Next hunk" }).click();
    assert.match(await page.locator(".ld-hunk:focus").textContent(), /-30/);
    await page.getByRole("button", { name: "Previous hunk" }).click();
    assert.match(await page.locator(".ld-hunk:focus").textContent(), /-10/);
    await page.locator(".ld-move").first().click();
    assert.equal(await page.locator(".ld-add:focus").count(), 1);
    await render("@@ -0,0 +1,5000 @@\n" + "+foo\n".repeat(5000));
    assert.ok((await page.locator(".ld-row").count()) <= 300);
    await page.getByRole("button", { name: "Next page" }).click();
    assert.ok((await page.locator(".ld-row").count()) <= 300);
    await render("@@ -1 +1 @@\n-a1b2c\n+a3b4c");
    assert.deepEqual(await page.locator(".ld-del mark").allTextContents(), [
      "1",
      "2",
    ]);
  },
);
