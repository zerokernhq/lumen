const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const vm = require("node:vm");
test("suggestions replace only complete lines covering the target", () => {
  const plan = vm.runInNewContext(
    fs.readFileSync("web/agent.js", "utf8") + "\nreplaceLines",
  );
  const replace = (...args) => plan(...args).text;
  const change = (before, after) => ({ before, after, summary: "fix" });
  assert.equal(replace("x\nx\n", 2, change("x", "y")), "x\ny\n");
  assert.equal(replace("a\nb", 1, change("a\nb", "y\nz")), "y\nz");
  assert.equal(replace("a\n\nb", 2, change("", "y")), "a\ny\nb");
  assert.equal(replace("a\n", 1, change("a", "")), "");
  assert.equal(replace("a\nb\nc\n", 2, change("b", "")), "a\nc\n");
  const single = plan("a\nb\nc\n", 2, change("a\nb\nc", "a\nz\nc"));
  assert.equal(single.patch, "@@ -1,3 +1,3 @@\n a\n-b\n+z\n c");
  assert.equal(single.added, 1);
  assert.equal(single.removed, 1);
  const insert = plan("a\nc", 1, change("a\nc", "a\nb\nc"));
  assert.equal(insert.patch, "@@ -1,2 +1,3 @@\n a\n+b\n c");
  assert.equal(insert.text, "a\nb\nc");
  const remove = plan("a\nb\nc", 2, change("a\nb\nc", "a\nc"));
  assert.equal(remove.patch, "@@ -1,3 +1,2 @@\n a\n-b\n c");
  assert.equal(remove.text, "a\nc");
  assert.throws(() => replace("a\nb", 2, change("a", "x")), /match/);
  assert.throws(() => replace("a\na\na", 2, change("a\na", "x")), /Multiple/);
  assert.throws(() => replace("a", 1, change("a", "x\r")), /invalid/);
});
test(
  "line feedback in a trusted workspace",
  { skip: process.platform === "win32" },
  async (t) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-feedback-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const root = path.join(temp, "fixture");
    fs.mkdirSync(root);
    const file = path.join(root, "app.js");
    const original = "\uFEFF// demo\r\nlet count = 1;\r\nlog(count);\r\n";
    fs.writeFileSync(file, original);
    const log = path.join(temp, "calls");
    const exe = path.join(temp, "stub");
    fs.writeFileSync(
      exe,
      `#!/usr/bin/env python3
import json, sys, time
data=json.loads(sys.stdin.read().splitlines()[-1])
with open(${JSON.stringify(log)},"a") as f: print(json.dumps(data),file=f)
if isinstance(data,list):
    print(' '*120,flush=True)
    time.sleep(1)
    print(json.dumps([{'before':'let count = 1;','after':'const count = 1;','summary':'Update '+note['path']} for note in data]))
    sys.exit(0)
if 'slow' in data['comment']: time.sleep(1)
if 'malformed' in data['comment']: print('invalid')
elif data.get('history'): print(json.dumps({'before':'let count = 1;','after':'const count = 2;','summary':'Revised the value'}))
elif 'large' in data['comment']: print(json.dumps({'before':'let count = 1;','after':'x;\\n'*100000+'end();','summary':'Replace one with 100001 lines'}))
else: print(json.dumps({'before':'let count = 1;','after':'const count = 1;','summary':'Use <img src=x> as literal text'}))
`,
      { mode: 0o700 },
    );
    const calls = () =>
      fs.existsSync(log)
        ? fs
            .readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
    process.env.LUMEN_CODEX = process.env.LUMEN_CLAUDE = exe;
    delete process.env.CODEX_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const browser = await chromium.launch({ channel: "chrome" });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(6500);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = async (address, line = 2) => {
      await page.goto(address + "/?path=app.js&line=" + line);
      await page.locator("#rows code").first().waitFor();
    };
    const write = async (text) => {
      await page.click("#noteBtn");
      await page.fill("#dialog textarea", text);
    };
    await t.test(
      "read-only notes stay private, navigate in order and resolve",
      async () => {
        await withServer("./lumen", root, async ({ address }) => {
          await open(address);
          await write("second");
          assert.equal(await button("Ask Codex").count(), 0);
          await page.keyboard.press("Control+Enter");
          await open(address, 1);
          await write("first");
          await button("Save note").click();
          await page.keyboard.press("F8");
          await page.waitForURL((u) => u.searchParams.get("line") === "2");
          await page.keyboard.press("Shift+F8");
          await page.waitForURL((u) => u.searchParams.get("line") === "1");
          await page.locator("#rows .annotated").first().click();
          await button("Resolve").click();
          await page.click("#notesBtn");
          await button("Hide resolved").click();
          assert.equal(await button("Edit note").count(), 1);
          await button("Show all notes").click();
          await button("Edit note").last().click();
          await button("Reopen").click();
          assert.equal(await page.locator("#rows .annotated").count(), 2);
          assert.deepEqual(calls(), []);
        });
      },
    );
    await withServer(
      "./lumen",
      root,
      async ({ address }) => {
        await t.test(
          "send, continue reviewing, then accept a literal diff with CRLF and BOM",
          async () => {
            await open(address);
            await write("slow: use const");
            await button("Save note").click();
            assert.deepEqual(calls(), []);
            await page.click("#rows .annotated");
            await button("Ask Codex").click();
            await button("Continue reviewing").click();
            await page.click("#notesBtn");
            await button("Review fix").click();
            assert.equal(await page.locator("#fixView img").count(), 0);
            await page.getByText("Use <img src=x> as literal text").waitFor();
            assert.equal(calls().length, 1);
            assert.equal(calls()[0].line, 2);
            assert.equal(calls()[0].comment, "slow: use const");
            assert.equal(fs.readFileSync(file, "utf8"), original);
            await button("Apply fix").click();
            await page
              .locator("#rows code")
              .filter({ hasText: "const count" })
              .waitFor();
            assert.equal(
              fs.readFileSync(file, "utf8"),
              original.replace("let", "const"),
            );
            await page.getByText(/Resolved .*slow: use const/).waitFor();
          },
        );
        await t.test(
          "retry after malformed output, discard and reject an intervening save",
          async () => {
            fs.writeFileSync(file, original);
            await open(address);
            await write("malformed");
            if (await button("Reopen").count()) {
              await button("Reopen").click();
              await write("malformed");
              await button("Use current line").click();
            }
            await button("Ask Codex").click();
            await page.locator(".fix [role=alert]").waitFor();
            await button("Back to note").click();
            assert.equal(
              await page.inputValue("#dialog textarea"),
              "malformed",
            );
            await page.fill("#dialog textarea", "try again");
            await button("Ask Codex").click();
            await button("Discard fix").click();
            assert.equal(fs.readFileSync(file, "utf8"), original);
            await write("stale");
            await button("Ask Codex").click();
            await button("Apply fix").waitFor();
            fs.writeFileSync(file, original + "// changed");
            await button("Apply fix").click();
            await page
              .locator(".fix [role=alert]")
              .filter({ hasText: "File changed" })
              .waitFor();
            assert.equal(
              fs.readFileSync(file, "utf8"),
              original + "// changed",
            );
          },
        );
        await t.test(
          "refine twice without writing or persisting follow-ups",
          async () => {
            fs.writeFileSync(file, original);
            await open(address);
            await write("use const");
            await button("Use current line").click();
            await button("Ask Codex").click();
            const turns = ["also change the value", "please check <img src=x>"];
            for (const message of turns) {
              await button("Refine").click();
              await page.fill("#dialog textarea", message);
              await button("Send follow-up").click();
              await button("Apply fix").waitFor();
            }
            const last = calls().at(-1);
            assert.equal(last.comment, "use const");
            assert.equal(last.line, 2);
            assert.deepEqual(
              last.history.map((t) => t.followup),
              turns,
            );
            assert.equal(last.history[0].replacement, "const count = 1;");
            assert.equal(last.history[1].replacement, "const count = 2;");
            await page.locator("#fixView summary").click();
            await page.getByText(turns[1], { exact: false }).waitFor();
            assert.equal(await page.locator("#fixView img").count(), 0);
            assert.ok(
              !(
                await page.evaluate(() => JSON.stringify(localStorage))
              ).includes(turns[0]),
            );
            assert.equal(fs.readFileSync(file, "utf8"), original);
            const prior = calls().length;
            fs.writeFileSync(file, original + "// stale");
            await button("Refine").click();
            await page.fill("#dialog textarea", "one more");
            await button("Send follow-up").click();
            await page
              .locator(".fix [role=alert]")
              .filter({ hasText: "Source changed" })
              .waitFor();
            assert.equal(calls().length, prior);
            await page.keyboard.press("Escape");
          },
        );
      },
      ["--edit", "--agent=codex"],
    );
    await t.test(
      "patch requires a matching local line and separate confirmation",
      async () => {
        await withServer(
          "./lumen",
          root,
          async ({ address }) => {
            fs.writeFileSync(file, original);
            await open(address);
            await page.click("#gitBtn");
            await page.waitForSelector("#patchBtn");
            const patch =
              "diff --git a/app.js b/app.js\n--- a/app.js\n+++ b/app.js\n@@ -1,3 +1,3 @@\n // demo\n-let count = 0;\n+let count = 1;\n log(count);\n";
            await page.setInputFiles("#patchInput", {
              name: "test.patch",
              mimeType: "text/plain",
              buffer: Buffer.from(patch),
            });
            const prior = calls().length;
            for (const kind of ["del", "add"]) {
              await page.locator(".ld-" + kind + " button").click();
              await page.fill("#dialog textarea", "patch fix");
              await button("Ask Claude").click();
              if (kind === "del") {
                await page.getByText(/Nothing was sent/).waitFor();
                await page.keyboard.press("Escape");
              }
            }
            await button("Send to Claude").waitFor();
            assert.equal(calls().length, prior);
            await button("Send to Claude").click();
            await button("Refine").click();
            await page.fill("#dialog textarea", "change to 2");
            await button("Send follow-up").click();
            await button("Apply fix").click();
            await page
              .locator(".reviewNote")
              .filter({ hasText: "Resolved" })
              .waitFor();
            assert.equal(calls().length, prior + 2);
            assert.equal(calls().at(-1).comment, "patch fix");
            assert.equal(
              fs.readFileSync(file, "utf8"),
              original.replace("let count = 1", "const count = 2"),
            );
          },
          ["--edit", "--agent=claude"],
        );
      },
    );
    await t.test(
      "a phone can send and inspect a change without writing it",
      async () => {
        fs.writeFileSync(file, original);
        await withServer(
          "./lumen",
          root,
          async ({ address }) => {
            const phone = await browser.newPage({
              isMobile: true,
              hasTouch: true,
              viewport: { width: 320, height: 568 },
            });
            try {
              phone.setDefaultTimeout(7500);
              phone.on("pageerror", (e) => errors.push(e.message));
              await phone.goto(address + "/?path=app.js&line=2");
              await phone.waitForSelector("#rows code");
              await phone.tap("#noteBtn");
              await phone.fill(
                "#dialog textarea",
                "Only change this declaration",
              );
              const ask = phone.getByRole("button", { name: "Ask Codex" });
              await phone.evaluate(() => {
                Object.defineProperty(visualViewport, "height", {
                  value: 294,
                  configurable: true,
                });
                visualViewport.dispatchEvent(new Event("resize"));
              });
              for (const action of [
                ask,
                phone.getByRole("button", { name: "Save note" }),
              ]) {
                assert.equal(
                  await action.evaluate(
                    (b) => getComputedStyle(b).justifyContent,
                  ),
                  "center",
                );
              }
              const rect = await ask.boundingBox();
              assert.ok(rect.y + rect.height <= 294);
              await ask.tap();
              await phone.evaluate(() => {
                delete visualViewport.height;
                visualViewport.dispatchEvent(new Event("resize"));
              });
              await phone.waitForSelector("#fixView .ld-add");
              assert.equal(
                await phone
                  .locator("#fixView")
                  .evaluate((el) => el.scrollWidth - el.clientWidth),
                0,
              );
              assert.equal(
                await phone.evaluate(() => document.activeElement.textContent),
                "Back",
              );
              await phone.getByRole("button", { name: "Refine" }).tap();
              await phone.getByRole("button", { name: "Cancel" }).tap();
              await phone.getByRole("button", { name: "Discard fix" }).tap();
              assert.equal(fs.readFileSync(file, "utf8"), original);
            } finally {
              await phone.close();
            }
          },
          ["--edit", "--agent=codex"],
        );
      },
    );
    await t.test(
      "a 100,001-line replacement is paged, reviewable and applied in full",
      async () => {
        fs.writeFileSync(file, original);
        await withServer(
          "./lumen",
          root,
          async ({ address }) => {
            await open(address);
            await write("large replacement");
            await button("Ask Codex").click();
            const diff = page.locator("#fixDiff");
            await diff.locator(".ld-del").waitFor();
            assert.equal(await page.locator("dialog[open]").count(), 0);
            assert.ok((await diff.locator(".ld-row").count()) <= 240);
            await page
              .locator("#fixView .added")
              .filter({ hasText: "+100,001" })
              .waitFor();
            assert.equal(fs.readFileSync(file, "utf8"), original);
            for (const [width, height] of [
              [1360, 760],
              [320, 640],
              [844, 390],
            ]) {
              await page.setViewportSize({ width, height });
              await page
                .getByRole("button", { name: "Last page", exact: true })
                .click();
              await diff
                .locator(".ld-add")
                .filter({ hasText: "end();" })
                .waitFor();
              const state = await page.evaluate(() => {
                const panel = document.querySelector("#fixView");
                const rect = panel
                  .querySelector(".action")
                  .getBoundingClientRect();
                const nav = panel.querySelector(".ld-tools");
                return [
                  panel.scrollWidth <= innerWidth,
                  rect.top >= 0 && rect.bottom <= innerHeight,
                  nav.scrollWidth <= nav.clientWidth,
                ];
              });
              assert.deepEqual(state, [true, true, true]);
              await page
                .getByRole("button", { name: "First page", exact: true })
                .click();
              await diff.locator(".ld-del").waitFor();
            }
            await page.keyboard.press("Escape");
            await page.waitForSelector("#fixView", { state: "detached" });
            await page.setViewportSize({ width: 1360, height: 760 });
            await page.click("#rows .annotated");
            await button("Apply fix").click();
            await page.waitForSelector("#fixView", { state: "detached" });
            assert.ok(
              fs.readFileSync(file, "utf8") ===
                original.replace(
                  "let count = 1;",
                  "x;\r\n".repeat(100000) + "end();",
                ),
            );
          },
          ["--edit", "--agent=codex"],
        );
      },
    );
    await t.test(
      "one streamed batch, separate choices for each file",
      async () => {
        const second = path.join(root, "b.js");
        fs.writeFileSync(file, original);
        fs.writeFileSync(second, original);
        await withServer(
          "./lumen",
          root,
          async ({ address }) => {
            await page.setViewportSize({ width: 360, height: 720 });
            const count = calls().length;
            for (const name of ["app.js", "b.js"]) {
              await page.goto(address + "/?path=" + name + "&line=2");
              await page.locator("#rows code").first().waitFor();
              await write("Change " + name);
              await button("Save note").click();
            }
            await page.keyboard.press("Control+Shift+Enter");
            await button("Send 2 to Codex").waitFor();
            assert.equal(calls().length, count);
            await button("Send 2 to Codex").click();
            await page
              .locator(".fix [role=status]")
              .filter({ hasText: "121 B" })
              .waitFor();
            await page.getByText("Update app.js").waitFor();
            assert.equal(
              await page.evaluate(() => document.body.scrollWidth),
              360,
            );
            assert.equal(calls().length, count + 1);
            assert.equal(calls().at(-1).length, 2);
            assert.equal(fs.readFileSync(file, "utf8"), original);
            await button("Apply fix").click();
            await page.getByText("Update b.js").waitFor();
            await button("Discard fix").click();
            assert.equal(
              fs.readFileSync(file, "utf8"),
              original.replace("let", "const"),
            );
            assert.equal(fs.readFileSync(second, "utf8"), original);
          },
          ["--edit", "--agent=codex"],
        );
      },
    );
    assert.deepEqual(errors, []);
  },
);
