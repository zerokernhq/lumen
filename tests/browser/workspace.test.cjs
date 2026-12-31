const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");

test("workspace reader regressions", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-reader-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  const source = "one\ntwo\nthree\n";
  write("000.dat", Buffer.from([0, 1]));
  write("README.md", Buffer.from([0, 1]));
  write("app.js", source);
  write("style.css", "#panel { color: #abc }");
  write("query.sql", "select '--' -- note");
  write(
    "guide.md",
    [
      "2 * 3 * 4 and *text* [docs](https://example.com) [bad](javascript:void)",
      "",
      "- here",
      "  - there",
      "- back",
      "",
      "|a|b|",
      "|-|-|",
      "|c|d|",
    ].join("\n"),
  );
  fs.mkdirSync(path.join(dir, "src"));
  for (let i = 0; i < 110; i++) write("src/" + i + ".txt", "value " + i);
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  await withServer("./lumen", dir, async ({ address }) => {
    const open = async (page, name, line = 1) => {
      await page.goto(
        address + (name ? "/?path=" + name + "&line=" + line : ""),
      );
      await page.locator("#tree button").first().waitFor();
    };
    const save = async (page, text) => {
      await page.click("#noteBtn");
      await page.fill("#dialog textarea", text);
      await page.getByText("Save note", { exact: true }).click();
      await page.locator("#dialog").waitFor({ state: "hidden" });
    };
    await t.test(
      "notes survive concurrent tabs, reload and a stale edit",
      async (t) => {
        const ctx = await browser.newContext();
        t.after(() => ctx.close());
        ctx.setDefaultTimeout(4000);
        const a = await ctx.newPage(),
          b = await ctx.newPage();
        await Promise.all([open(a, "app.js", 2), open(b, "app.js", 3)]);
        await Promise.all([save(a, "first"), save(b, "second")]);
        await a.reload();
        await a.locator("#tree button").first().waitFor();
        assert.equal(await a.locator("#rows .annotated").count(), 2);
        await b.locator('#rows [title="first"]').click();
        await a.locator('#rows [title="first"]').click();
        await a.getByText("Delete note", { exact: true }).click();
        await b.locator('#rows [title="first"]').waitFor({ state: "detached" });
        await b.getByText("Save note", { exact: true }).click();
        await b.getByText(/changed in another tab/).waitFor();
        await b.reload();
        await b.locator('#rows [title="second"]').waitFor();
        assert.equal(await b.locator("#rows .annotated").count(), 1);
      },
    );
    await t.test(
      "earlier notes require confirmation and cannot overwrite current ones",
      async (t) => {
        const prior = await browser.newPage();
        t.after(() => prior.close());
        prior.setDefaultTimeout(5000);
        const response = await prior.request.get(address + "/api/files");
        const previous = response
          .headers()
          ["x-workspace"].split("-")
          .slice(0, 3)
          .join("-");
        await open(prior, "app.js", 1);
        await save(prior, "current");
        await prior.evaluate((key) => {
          localStorage.setItem(
            "lumen:" + key + ":notes",
            JSON.stringify([
              { path: "app.js", line: 1, text: "older" },
              { path: "app.js", line: 2, text: "restore this" },
            ]),
          );
        }, previous);
        await open(prior, "app.js", 1);
        await prior.click("#notesBtn");
        assert.equal(await prior.locator(".noteText").count(), 1);
        await prior.getByText("Restore earlier notes", { exact: true }).click();
        await prior.getByText(/may belong to a different project/).waitFor();
        await prior.getByText("Restore notes", { exact: true }).click();
        assert.equal(await prior.locator(".noteText").count(), 2);
        assert.match(await prior.textContent("#results"), /restore this/);
        assert.doesNotMatch(await prior.textContent("#results"), /older/);
        await prior.reload();
        await prior.locator('#rows [title="current"]').waitFor();
        await prior.locator('#rows [title*="File changed"]').waitFor();
      },
    );
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    await t.test(
      "read-only notes flag changed files until the reader confirms the line",
      async () => {
        await open(page, "app.js", 2);
        await save(page, "confirm this");
        write("app.js", "extra\n" + source);
        await open(page, "app.js");
        await page.click("#notesBtn");
        assert.match(await page.textContent(".noteText"), /File changed/);
        await page.getByText("Edit note", { exact: true }).click();
        await page.getByText("Use current line").click();
        await page.getByText("Save note", { exact: true }).click();
        await page.locator('#rows [title="confirm this"]').waitFor();
        assert.doesNotMatch(
          await page.textContent(".noteText"),
          /File changed/,
        );
      },
    );
    await t.test(
      "a binary first entry does not strand a fresh visit",
      async (t) => {
        const fresh = await browser.newPage();
        t.after(() => fresh.close());
        fresh.setDefaultTimeout(4000);
        await open(fresh);
        await fresh.locator("#rows code").first().waitFor();
        assert.equal(new URL(fresh.url()).searchParams.get("path"), "app.js");
        assert.equal(
          await fresh
            .locator("#tabs [title='000.dat'], #tabs [title='README.md']")
            .count(),
          0,
        );
        await open(fresh, "000.dat");
        await fresh.getByText(/Only UTF-8/).waitFor();
      },
    );
    await t.test(
      "file results expose the cap and workspace search accepts folders",
      async () => {
        await open(page, "style.css");
        await page.fill("#filter", "src");
        assert.match(await page.textContent("#tree"), /100 of 110/);
        await page.click("#workspaceSearch");
        await page.fill("#workspaceInclude", "src");
        await page.fill("#workspaceQuery", "value 105");
        await page.press("#workspaceQuery", "Enter");
        await page
          .locator(".workspaceHits button")
          .getByText("src/105.txt:1")
          .waitFor();
      },
    );
    await t.test(
      "history write limits cannot interrupt line navigation",
      async () => {
        await open(page, "app.js", 1);
        await page.evaluate(() => {
          history.replaceState = () => {
            throw new DOMException("Throttled", "SecurityError");
          };
        });
        await page.click('#rows [data-index="2"] button');
        assert.equal(
          await page.locator("#rows .active").getAttribute("data-index"),
          "2",
        );
      },
    );
    await t.test(
      "CSS selectors and SQL comment markers respect the file type",
      async () => {
        await open(page, "style.css");
        assert.equal(await page.locator("#rows .comment").count(), 0);
        await open(page, "query.sql");
        assert.equal(await page.textContent("#rows .comment"), "-- note");
      },
    );
    await t.test(
      "preview preserves arithmetic and renders safe links, nested lists and tables",
      async () => {
        await open(page, "guide.md");
        await page.click("#previewBtn");
        const article = page.locator(".lv-article");
        assert.match(await article.textContent(), /2 \* 3 \* 4/);
        assert.equal(await article.locator("em").textContent(), "text");
        assert.equal(
          await article.locator("a").getAttribute("href"),
          "https://example.com/",
        );
        assert.equal(
          await article.locator("ul > li > ul > li").textContent(),
          "there",
        );
        assert.equal(await article.locator("td").count(), 2);
      },
    );
  });
});
