const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const script = path.join(__dirname, "../../web/views.js");
global.window = {};
require(script);
const { kind, headings, foldRanges } = window.Views;
delete global.window;

test("only supported formats request a preview", () => {
  assert.equal(kind("docs/README.MD"), "Markdown");
  assert.equal(kind("a.tsv"), "Table");
  assert.equal(kind("icon.JPEG"), "Image");
  assert.equal(kind("icon.bmp.blood"), "");
  assert.equal(kind("icon.svg"), "");
});

test("Markdown sections ignore fenced snippets and preserve source locations", () => {
  const lines = [
    "Title",
    "===",
    "body",
    "## Sub ##",
    "~~~~js",
    "# hidden",
    "~~~",
    "hidden",
    "---",
    "~~~~",
    "# Next",
    "body",
  ];
  assert.deepEqual(headings(lines), [
    { name: "Title", line: 0, level: 1 },
    { name: "Sub", line: 3, level: 2 },
    { name: "Next", line: 10, level: 1 },
  ]);
  const ranges = foldRanges(lines, "notes.md");
  assert.equal(ranges.get(0), 9);
  assert.equal(ranges.get(3), 9);
  assert.equal(ranges.get(10), 11);
});

test("fold nested delimiters while ignoring literals and comments", () => {
  const lines = [
    "fn name() {",
    "  // }",
    "  if (a) {",
    '    let text = "}"',
    "    /* }",
    "    } */",
    "  }",
    "  array = [",
    "    0,",
    "  ]",
    "}",
  ];
  const ranges = foldRanges(lines, "code.blood");
  assert.deepEqual(
    [...ranges],
    [
      [2, 6],
      [7, 9],
      [0, 10],
    ],
  );
  assert.equal(foldRanges(["{", "}"], "file.txt").size, 0);
});

test("Python folds terminate at the last indented line", () => {
  const lines = [
    "class Example:",
    '    """Description:',
    "inside string",
    '    """',
    "    def f(self): # handler",
    "        return ':'",
    "",
    "# next",
    "pass",
  ];
  assert.deepEqual(
    [...foldRanges(lines, "code.py")],
    [
      [4, 5],
      [0, 5],
    ],
  );
});

test(
  "browser previews preserve text, line numbers and reject raw markup",
  { skip: !process.env.PW },
  async (t) => {
    const { chromium } = require(process.env.PW);
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const requests = [];
    page.on("request", (req) => requests.push(req.url()));
    await page.setContent("<div id='preview'></div>");
    await page.addScriptTag({ path: script });
    await page.addStyleTag({
      path: path.join(__dirname, "../../web/views.css"),
    });
    const render = (file, text) =>
      page.evaluate(
        ({ file, text }) => {
          Views.render(document.querySelector("#preview"), file, text);
        },
        { file, text },
      );
    await render(
      "data.csv",
      '\ufeffname;value\r\n"left;right";"say ""yes""\nnext"\r\nlast;end',
    );
    assert.deepEqual(await page.locator("td").allTextContents(), [
      "left;right",
      'say "yes"\nnext',
      "last",
      "end",
    ]);
    assert.equal(
      await page.locator("tr").last().getAttribute("data-line"),
      "3",
    );
    await render(
      "doc.md",
      '# Title\n\n<img src="https://invalid.example/">&\n![remote](https://invalid.example/)\n\n- first\n- second\n\n~~~\n# ignored\n~~~\n\nA | B\n---|---\nx | y',
    );
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.locator("li").count(), 2);
    assert.equal(await page.locator("pre code").textContent(), "# ignored");
    assert.deepEqual(await page.locator("td").allTextContents(), ["x", "y"]);
    assert.equal(await page.locator("img,script[src],iframe").count(), 0);
    await render(
      "doc.mdx",
      "---\nname: |\n  ---\n# hidden\n---\n# Visible\n<Example />",
    );
    assert.equal(await page.locator("h1").count(), 1);
    assert.equal(await page.locator("h1").getAttribute("data-line"), "5");
    assert.equal(await page.locator("p").textContent(), "<Example />");
    assert.equal(await page.locator("example").count(), 0);
    assert.deepEqual(
      headings(["---", "name: |", "  ---", "# hidden", "---", "# Visible"]),
      [{ line: 5, level: 1, name: "Visible" }],
    );
    await render("doc.md", "+++\r\ntitle = 'hidden'\r\n+++");
    assert.equal(await page.locator("article").innerHTML(), "");
    await render("doc.md", "---\n# Unclosed");
    assert.equal(await page.locator("h1").textContent(), "Unclosed");
    assert.deepEqual(requests, []);
    await render("ragged.tsv", "a\tb\n".repeat(160) + "a\t".repeat(220));
    assert.ok((await page.locator("td").count()) <= 20000);
    await page.route("http://reader.local/**", (route) => {
      if (route.request().resourceType() === "document") {
        return route.fulfill({
          contentType: "text/html",
          body: "<div id='preview' style='height:500px'></div>",
        });
      }
      return route.fulfill({
        contentType: "image/gif",
        body: Buffer.from(
          "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
          "base64",
        ),
      });
    });
    await page.goto("http://reader.local/");
    await page.addScriptTag({ path: script });
    await page.addStyleTag({
      path: path.join(__dirname, "../../web/views.css"),
    });
    await render("icons/mark & label.gif");
    await page.locator("img").evaluate((img) => img.decode());
    assert.equal(
      requests.at(-1),
      "http://reader.local/api/image?path=icons%2Fmark%20%26%20label.gif",
    );
    await page.getByRole("button", { name: "Zoom in" }).click();
    assert.match(await page.locator(".lv-tools span").textContent(), /125%/);
    await page.keyboard.press("0");
    assert.match(await page.locator(".lv-tools span").textContent(), /Fit/);
  },
);
