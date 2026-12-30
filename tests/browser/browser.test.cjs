// Build Lumen first, then PW=/path/to/playwright node --test browser.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("read a local workspace in Chrome", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "src"));
  const source = [
    "pub fn launch() {",
    '    let name = "café"',
    "    // <img src=x onerror=alert(1)>",
    "}",
    "pub fn render() {}",
  ].join("\r\n");
  fs.writeFileSync(path.join(dir, "src", "main.blood"), source);
  fs.writeFileSync(
    path.join(dir, "huge.go"),
    "package main\n" +
      "// regular source\n".repeat(399998) +
      "func finish() {}\n",
  );
  fs.writeFileSync(
    path.join(dir, "read me.md"),
    "# Overview\n\nRead **this**\n\n## More\n",
  );
  fs.writeFileSync(path.join(dir, "data.csv"), 'name,value\n"red, green",2\n');
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", dir, async ({ address }) => {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    async function open(file, line = 1) {
      await p.goto(
        address + "/?path=" + encodeURIComponent(file) + "&line=" + line,
      );
      await p.locator("#rows .line code").first().waitFor();
    }
    await t.test(
      "find literal source, jump by symbol and use history",
      async () => {
        await open("src/main.blood");
        assert.equal(await p.locator("#rows img").count(), 0);
        await p
          .locator("#symbols button")
          .filter({ hasText: "render" })
          .click();
        await p.waitForURL(/line=5/);
        await p.keyboard.press("Control+f");
        await p.locator("#find").fill("café");
        await p.locator("#rows mark").filter({ hasText: "café" }).waitFor();
        await p.keyboard.press("Escape");
        await p.keyboard.press("Control+p");
        await p.locator("#filter").fill("rdme");
        await p.locator("#filter").press("Enter");
        await p.waitForURL(
          (url) => url.searchParams.get("path") === "read me.md",
        );
        await p.locator("#tabs").filter({ hasText: "read me.md" }).waitFor();
        assert.match(await p.locator("#tabs").textContent(), /main\.blood/);
        await p.goBack();
        await p.waitForURL(
          (url) => url.searchParams.get("path") === "src/main.blood",
        );
        await p
          .locator("#rows .line code")
          .filter({ hasText: "launch" })
          .waitFor();
      },
    );
    await t.test(
      "filter workspace results, reject invalid regex and open a match",
      async () => {
        await open("src/main.blood");
        await p.locator("#workspaceSearch").click();
        const query = p.locator("#workspaceQuery");
        const status = p.locator("#workspaceStatus");
        await p.locator("#workspaceInclude").fill("*.blood, *.md");
        await p.locator("#workspaceExclude").fill("src/**");
        await query.fill("café");
        await query.press("Enter");
        await status.filter({ hasText: "0 matches" }).waitFor();
        await p.locator("#workspaceRegex").check();
        await query.fill("[");
        await query.press("Enter");
        await status.filter({ hasText: /invalid/i }).waitFor();
        await query.fill("^## more$");
        await query.press("Enter");
        await p
          .locator("#results button")
          .filter({ hasText: "read me.md:5" })
          .click();
        await p.waitForURL(
          (url) =>
            url.searchParams.get("path") === "read me.md" &&
            url.searchParams.get("line") === "5",
        );
        await p.locator("#rows code").filter({ hasText: "## More" }).waitFor();
      },
    );
    await t.test("jump to the last of 400,000 lines on mobile", async () => {
      await p.setViewportSize({ width: 375, height: 740 });
      await open("huge.go");
      await p.locator("#outlineBtn").click();
      await p.locator("#symbols button").filter({ hasText: "finish" }).click();
      await p.waitForURL(/line=400000/);
      const last = p
        .locator("#rows .line code")
        .filter({ hasText: "func finish() {}" });
      await last.waitFor();
      assert.ok((await last.boundingBox()).y < 740);
      assert.ok((await p.locator("#rows .line").count()) < 100);
      assert.equal(await p.evaluate(() => document.body.scrollWidth), 375);
      await p.reload();
      await last.waitFor();
      await p.setViewportSize({ width: 1440, height: 900 });
    });
    await t.test(
      "switch between a Markdown preview and the source",
      async () => {
        await open("read me.md");
        await p.locator("#previewBtn").click();
        await p.getByRole("heading", { name: "Overview" }).waitFor();
        await p.locator("#previewBtn").click();
        await p
          .locator("#rows code")
          .filter({ hasText: "# Overview" })
          .waitFor();
      },
    );
    await t.test(
      "load Mermaid only for a diagram in Markdown, without external resources",
      async () => {
        const urls = [];
        const recorded = (request) => urls.push(request.url());
        p.on("request", recorded);
        await open("read me.md");
        await p.click("#previewBtn");
        await p.locator(".lv-article").waitFor();
        assert.ok(!urls.some((url) => url.endsWith("/pele.js")));
        fs.writeFileSync(
          path.join(dir, "flow.md"),
          [
            "~~~mermaid",
            "flowchart LR",
            "  A[Open] --> B[Review]",
            '  click A "https://example.invalid"',
            "~~~",
            "",
            "~~~mermaid",
            "malformed diagram",
            "~~~",
          ].join("\n"),
        );
        await open("flow.md");
        await p.click("#previewBtn");
        const figure = p.locator(".lv-diagram svg").first();
        await figure.waitFor();
        assert.match(await figure.textContent(), /Review/);
        await p.setViewportSize({ width: 360, height: 780 });
        await p.waitForFunction(
          () =>
            document.querySelector(".lv-diagram svg").getBoundingClientRect()
              .width <= 360,
        );
        assert.equal(
          await p.locator(".lv-diagram a, .lv-diagram image").count(),
          0,
        );
        await p
          .locator("#preview")
          .getByText("malformed diagram", { exact: true })
          .waitFor();
        assert.equal(urls.filter((url) => url.endsWith("/pele.js")).length, 1);
        assert.ok(urls.every((url) => url.startsWith(address)));
        await p.setViewportSize({ width: 1440, height: 900 });
        await p.click("#previewBtn");
        assert.equal(await p.locator(".lv-diagram").count(), 0);
        p.off("request", recorded);
      },
    );
    await t.test("show quoted fields as a single table cell", async () => {
      await open("data.csv");
      await p.locator("#previewBtn").click();
      await p.getByRole("cell", { name: "red, green", exact: true }).waitFor();
    });
    await t.test(
      "fold and unfold a function without losing source",
      async () => {
        await open("src/main.blood");
        const body = p.locator("#rows code").filter({ hasText: "café" });
        await body.waitFor();
        await p.locator("#foldBtn").click();
        await body.waitFor({ state: "hidden" });
        await p.locator("#foldBtn").click();
        await body.waitFor();
      },
    );
    await t.test(
      "pin a snapshot and detect two same-size changes",
      async () => {
        const pathOnDisk = path.join(dir, "watch.go");
        const version = (n) => "package main\nfunc watch" + n + "() {}\n";
        fs.writeFileSync(pathOnDisk, version(1));
        await open("watch.go", 2);
        await p.locator("#splitBtn").click();
        const pinned = p.locator("#pinRows code").filter({ hasText: "watch1" });
        await pinned.waitFor();
        for (const change of [2, 3]) {
          fs.writeFileSync(pathOnDisk, version(change));
          await p
            .locator("#rows code")
            .filter({ hasText: "watch" + change })
            .waitFor();
          assert.ok(await pinned.isVisible());
          assert.equal(new URL(p.url()).searchParams.get("line"), "2");
        }
        await p.locator('#tree [title="data.csv"]').click();
        await p
          .locator("#rows code")
          .filter({ hasText: "red, green" })
          .waitFor();
        assert.ok(await pinned.isVisible());
        await p.locator("#unpin").click();
        assert.ok(await p.locator("#pin").isHidden());
      },
    );
    await t.test(
      "restore open tabs, line positions and theme after reload",
      async () => {
        await open("src/main.blood", 5);
        await p.locator('#tree [title="data.csv"]').click();
        await p
          .locator("#rows code")
          .filter({ hasText: "red, green" })
          .waitFor();
        const background = () =>
          p
            .locator("body")
            .evaluate((node) => getComputedStyle(node).backgroundColor);
        const before = await background();
        await p.locator("#themeBtn").click();
        const after = await background();
        assert.notEqual(after, before);
        await p.reload();
        await p.locator('#tabs [title="src/main.blood"]').click();
        await p.waitForURL((url) => url.searchParams.get("line") === "5");
        assert.equal(await background(), after);
        assert.ok(await p.locator('#tabs [title="data.csv"]').isVisible());
      },
    );
    await t.test("save, edit, export and delete a line note", async () => {
      await open("src/main.blood", 2);
      await p.locator("#tree [aria-current]").waitFor();
      await p.locator("#noteBtn").click();
      await p.locator("#dialog textarea").fill("check this name");
      await p.getByRole("button", { name: "Save note" }).click();
      await p.reload();
      await p.locator("#rows .annotated").waitFor();
      await p.locator("#notesBtn").click();
      await p
        .locator("#results button")
        .filter({ hasText: "check this name" })
        .waitFor();
      await p.getByRole("button", { name: "Edit note" }).click();
      await p.locator("#dialog textarea").fill("renamed");
      await p.getByRole("button", { name: "Save note" }).click();
      const download = p.waitForEvent("download");
      await p.getByRole("button", { name: "Export notes" }).click();
      const saved = await download;
      assert.deepEqual(
        JSON.parse(fs.readFileSync(await saved.path(), "utf8")),
        [{ path: "src/main.blood", line: 2, text: "renamed" }],
      );
      await p.getByRole("button", { name: "Edit note" }).click();
      await p.getByRole("button", { name: "Delete note" }).click();
      await p.reload();
      await p.locator("#tree [aria-current]").waitFor();
      await p.locator("#notesBtn").click();
      assert.equal(await p.locator("#rows .annotated").count(), 0);
      assert.equal(
        await p.getByRole("button", { name: "Edit note" }).count(),
        0,
      );
    });
    await t.test("recover from unavailable and binary files", async () => {
      fs.writeFileSync(path.join(dir, "binary"), Buffer.from([0, 1]));
      for (const bad of ["missing", "binary"]) {
        await p.goto(address + "/?path=" + bad);
        await p
          .locator("#message")
          .filter({ hasText: /unavailable|UTF-8/ })
          .waitFor();
        await p.locator('#tree [title="data.csv"]').click();
        await p
          .locator("#rows code")
          .filter({ hasText: "red, green" })
          .waitFor();
        assert.ok(await p.locator("#message").isHidden());
      }
    });
    await t.test(
      "reveal an active file after the first explorer page",
      async () => {
        fs.mkdirSync(path.join(dir, "many"));
        for (let i = 0; i <= 400; i++)
          fs.writeFileSync(
            path.join(dir, "many", String(i).padStart(3, "0") + ".txt"),
            "content",
          );
        await open("many/400.txt");
        await p.locator("#tree summary").filter({ hasText: "many" }).waitFor();
        await p.locator("#collapse").click();
        await p.locator("#revealBtn").click();
        const active = p.locator('#tree [aria-current][title="many/400.txt"]');
        assert.ok(await active.isVisible());
        const rect = await active.boundingBox(),
          tree = await p.locator("#tree").boundingBox();
        assert.ok(rect.y >= tree.y && rect.y < tree.y + tree.height);
      },
    );
    await t.test("closing a folded final tab clears the viewport", async () => {
      const fresh = await browser.newPage();
      fresh.on("pageerror", (e) => errors.push(e.message));
      fresh.setDefaultTimeout(5000);
      try {
        await fresh.goto(address + "/?path=src%2Fmain.blood");
        await fresh.locator("#rows .line").first().waitFor();
        await fresh.locator("#foldBtn").click();
        await fresh.locator(".folded").waitFor();
        await fresh.locator('#tabs [aria-label^="Close"]').click();
        assert.equal(await fresh.locator("#rows .line").count(), 0);
      } finally {
        await fresh.close();
      }
    });
    assert.deepEqual(errors, []);
    assert.equal(
      fs.readFileSync(path.join(dir, "src", "main.blood"), "utf8"),
      source,
    );
  });
});
