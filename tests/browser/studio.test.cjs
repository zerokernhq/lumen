const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { pathToFileURL } = require("node:url");

test("work in a trusted local repository", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-trusted-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function git(...args) {
    return execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: os.devnull,
        },
      },
    );
  }
  git("init", "-b", "main");
  const doc = path.join(root, "main.blood");
  const original =
    "\uFEFFpub fn sample() {\r\n    // </li><img src=x onerror=alert(1)>\r\n}\r\n";
  fs.writeFileSync(doc, original);
  git("add", ".");
  git("commit", "-m", "First draft");
  git("switch", "-qc", "feature");
  fs.writeFileSync(path.join(root, "draft.txt"), "branch change\n");
  git("add", ".");
  git("commit", "-m", "Second draft");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(5000);
  const btn = (name) => p.getByRole("button", { name, exact: true });
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      const open = async () => {
        await p.goto(address + "/?path=main.blood");
        await p.locator("#tree [aria-current]").waitFor({ state: "attached" });
        await p.locator("#editBtn").waitFor();
      };
      await t.test(
        "preserve BOM and CRLF, avoid a stale overwrite, cancel safely",
        async () => {
          await open();
          await p.keyboard.press("Control+e");
          const draft = p.locator("#editor[open] #draft");
          await draft.waitFor();
          await draft.fill(
            (await draft.inputValue()).replace("sample", "revised"),
          );
          await draft.press("Control+s");
          await p
            .locator("#rows code")
            .filter({ hasText: "revised" })
            .waitFor();
          assert.equal(
            fs.readFileSync(doc, "utf8"),
            original.replace("sample", "revised"),
          );
          await p.click("#editBtn");
          await draft.fill("unsaved");
          fs.writeFileSync(doc, original);
          await p.click("#saveBtn");
          await p
            .locator("#editStatus")
            .filter({ hasText: "File changed" })
            .waitFor();
          assert.equal(await draft.inputValue(), "unsaved");
          assert.equal(fs.readFileSync(doc, "utf8"), original);
          await p.keyboard.press("Escape");
          await btn("Keep editing").click();
          assert.equal(await draft.inputValue(), "unsaved");
          await p.click("#cancelEdit");
          await btn("Discard changes").click();
          await draft.waitFor({ state: "hidden" });
          assert.equal(fs.readFileSync(doc, "utf8"), original);
        },
      );
      await t.test("create, stage and unstage a single file", async () => {
        await open();
        await p.click("#newBtn");
        await p.fill("#editPath", "new note.txt");
        await p.fill("#draft", "hello");
        await p.click("#saveBtn");
        await p.locator("#rows code").filter({ hasText: "hello" }).waitFor();
        assert.equal(
          fs.readFileSync(path.join(root, "new note.txt"), "utf8"),
          "hello",
        );
        await p.click("#gitBtn");
        await btn("Stage").click();
        await btn("Unstage").waitFor();
        assert.equal(git("diff", "--cached", "--name-only"), "new note.txt\n");
        await btn("Unstage").click();
        await btn("Stage").waitFor();
        assert.equal(git("diff", "--cached", "--name-only"), "");
      });
      await t.test(
        "review a branch or individual commit without including local changes",
        async () => {
          await open();
          await p.click("#gitBtn");
          await p.getByLabel("Compare with").fill("main");
          await btn("Review branch from merge base").click();
          await p
            .locator("#results button")
            .filter({ hasText: "draft.txt" })
            .click();
          await p
            .locator(".ld-add")
            .filter({ hasText: "branch change" })
            .waitFor();
          assert.doesNotMatch(
            await p.locator("#results").innerText(),
            /new note/,
          );
          await btn("Commits ahead of base").click();
          await p
            .locator("#results button")
            .filter({ hasText: "Second draft" })
            .waitFor();
          assert.doesNotMatch(
            await p.locator("#results").innerText(),
            /First draft/,
          );
          await btn("Back to changes").click();
          await btn("Commit history").click();
          await p
            .locator("#results button")
            .filter({ hasText: "First draft" })
            .click();
          await p.locator(".ld-add").filter({ hasText: "sample" }).waitFor();
          assert.equal(await p.locator("#preview img").count(), 0);
        },
      );
      await t.test(
        "review only unpushed commits against the tracked branch",
        async () => {
          git("branch", "--set-upstream-to=main");
          fs.writeFileSync(path.join(root, "draft.txt"), "uncommitted draft\n");
          await open();
          await p.click("#gitBtn");
          await p
            .getByRole("button", { name: /Unpushed commits · 1.*main/ })
            .click();
          await p
            .locator("#results button")
            .filter({ hasText: "Second draft" })
            .click();
          await p
            .locator("#reviewHead")
            .filter({ hasText: "Second draft" })
            .waitFor();
          await p
            .locator(".ld-add")
            .filter({ hasText: "branch change" })
            .waitFor();
          assert.doesNotMatch(
            await p.locator("#preview").innerText(),
            /uncommitted/,
          );
          await btn("Mark reviewed").click();
          await btn("Close review").click();
          await btn("Back to changes").waitFor();
          assert.doesNotMatch(
            await p.locator("#results").innerText(),
            /First draft/,
          );
        },
      );
      await t.test(
        "batch ordinary text search through the native endpoint",
        async () => {
          await open();
          const reads = [];
          p.on("request", (r) => reads.push(new URL(r.url()).pathname));
          await p.click("#workspaceSearch");
          await p.fill("#workspaceQuery", "Sample");
          await p.press("#workspaceQuery", "Enter");
          await p
            .locator("#results button")
            .filter({ hasText: "main.blood:1" })
            .click();
          assert.ok(reads.includes("/api/search"));
          assert.ok(!reads.includes("/api/search-file"));
        },
      );
      await t.test(
        "review imported patches without changing files",
        async () => {
          await open();
          await p.click("#gitBtn");
          await p.getByLabel("Compare with").waitFor();
          const patch =
            "diff --git a/main.blood b/main.blood\n--- a/main.blood\n+++ b/main.blood\n@@ -1 +1 @@\n-old\n+new\n";
          await p.setInputFiles("#patchInput", {
            name: "review.patch",
            mimeType: "text/plain",
            buffer: Buffer.from(patch),
          });
          await p.locator(".ld-add").filter({ hasText: "new" }).waitFor();
          await p.getByLabel("Mark reviewed main.blood").check();
          await p.getByText("1 of 1 reviewed").waitFor();
          await p.locator(".ld-add button").click();
          await p.fill("#dialog textarea", "Please review this line");
          await btn("Save note").click();
          await p.click("#notesBtn");
          await p.getByText(/Patch .*main.blood:1/).waitFor();
          assert.equal(fs.readFileSync(doc, "utf8"), original);
        },
      );
      await t.test(
        "read quoted Git paths only from headers and ignore mail signatures",
        async () => {
          await open();
          await p.click("#gitBtn");
          await p.getByLabel("Compare with").waitFor();
          await p.setInputFiles("#patchInput", {
            name: "mail.patch",
            mimeType: "text/plain",
            buffer: Buffer.from(
              'diff --git "a/d\\303\\251pl.sh" "b/d\\303\\251pl.sh"\n--- "a/d\\303\\251pl.sh"\n+++ "b/d\\303\\251pl.sh"\n@@ -0,0 +1 @@\n+++ b/README.md\n-- \n2.43.0\n',
            ),
          });
          await p.locator(".ld-add").waitFor();
          assert.deepEqual(
            await p
              .locator(".patch-row button")
              .evaluateAll((rows) =>
                rows.map((row) => row.getAttribute("aria-label")),
              ),
            ["dépl.sh"],
          );
          assert.equal(await p.locator(".ld-del").count(), 0);
        },
      );
      await t.test(
        "distinguish recursive diffs and Git paths without prefixes",
        async () => {
          await open();
          await p.click("#gitBtn");
          await p.getByLabel("Compare with").waitFor();
          const names = await p.evaluate(() =>
            reviewPatches(
              ["one", "two"]
                .map(
                  (name) =>
                    `diff -ru old/${name} new/${name}\n--- old/${name}\tdate\n+++ new/${name}\tdate\n@@ -1 +1 @@\n-old\n+new\n`,
                )
                .join(""),
            )
              .map(patchInfo)
              .map((part) => part.path),
          );
          assert.deepEqual(names, ["new/one", "new/two"]);
          await p.setInputFiles("#patchInput", {
            name: "bare.patch",
            mimeType: "text/plain",
            buffer: Buffer.from(
              "diff --git src/app.js src/app.js\n--- src/app.js\n+++ src/app.js\n@@ -1 +1 @@\n-old\n+new\n",
            ),
          });
          await p.getByLabel("Mark reviewed src/app.js").waitFor();
        },
      );
      await t.test(
        "open a public merge request, retain viewed files and annotate a deletion",
        async () => {
          await open();
          const patch = ["one", "two"]
            .map(
              (name) =>
                "diff --git a/" +
                name +
                " b/" +
                name +
                "\n--- a/" +
                name +
                "\n+++ b/" +
                name +
                "\n@@ -1 +1 @@\n-old\n+new\n",
            )
            .join("");
          let sha = "1".repeat(40);
          const seen = [];
          const title =
            "Handle deeply nested projects with " + "長い名前".repeat(50);
          await p.route("https://gitlab.com/api/**", async (r) => {
            seen.push(r.request().url());
            await r.fulfill({
              status: 200,
              headers: { "Access-Control-Allow-Origin": "*" },
              contentType: "text/plain",
              body: r.request().url().endsWith("/raw_diffs")
                ? patch
                : JSON.stringify({ title, sha }),
            });
          });
          const launch = async () => {
            await p.click("#gitBtn");
            await p.click("#linkBtn");
            await p
              .getByLabel("Review URL")
              .fill("https://gitlab.com/team/tools/repo/-/merge_requests/123");
            await btn("Open diff").click();
            await p
              .locator("#reviewHead")
              .filter({ hasText: "GitLab merge request" })
              .waitFor();
          };
          await launch();
          await p.locator(".changeTitle").filter({ hasText: title }).waitFor();
          assert.deepEqual(seen, [
            "https://gitlab.com/api/v4/projects/team%2Ftools%2Frepo/merge_requests/123",
            "https://gitlab.com/api/v4/projects/team%2Ftools%2Frepo/merge_requests/123/raw_diffs",
            "https://gitlab.com/api/v4/projects/team%2Ftools%2Frepo/merge_requests/123",
          ]);
          await btn("Mark reviewed").click();
          await btn("Next unreviewed").click();
          await p.locator(".ld-tools").filter({ hasText: "two" }).waitFor();
          await p.locator(".ld-del button").click();
          await p.fill("#dialog textarea", "Removal needs a test");
          await btn("Save note").click();
          await p.locator(".ld-del .annotated").waitFor();
          const exportReview = p.waitForEvent("download");
          await btn("Export review").click();
          const [note] = JSON.parse(
            fs.readFileSync(await (await exportReview).path(), "utf8"),
          );
          assert.equal(note.head, sha);
          assert.ok(note.fingerprint);
          await open();
          await launch();
          await p.getByText("1 of 2 reviewed").waitFor();
          await p.locator(".ld-tools").filter({ hasText: "two" }).waitFor();
          await p
            .locator(".reviewNote")
            .filter({ hasText: "Removal needs a test" })
            .waitFor();
          await btn("Close review").click();
          await p.locator("#rows code").first().waitFor();
          sha = "2".repeat(40);
          await open();
          await launch();
          await p.getByText(/Notes for earlier versions/).waitFor();
          assert.equal(await btn("Export review").count(), 0);
          await btn("Close review").click();
        },
      );
      await t.test(
        "fit long review titles and paths without hiding navigation",
        async () => {
          const title =
            "Preserve review progress when switching between branches in a workspace with multiple nested repositories and restore the selected file after refreshing the pull request " +
            "更新".repeat(35) +
            " <img> " +
            "x".repeat(195);
          const project = "platform/" + "build-tools-".repeat(7) + "workers";
          const filePath =
            "packages/" + "subsystem/".repeat(14) + "x".repeat(140) + ".ts";
          const patch =
            "diff --git a/" +
            filePath +
            " b/" +
            filePath +
            "\n--- a/" +
            filePath +
            "\n+++ b/" +
            filePath +
            "\n@@ -1 +1 @@\n-old\n+new\n";
          const url = "https://github.com/" + project + "/pull/198726";
          const api =
            "https://api.github.com/repos/" + project + "/pulls/198726";
          await p.route(api, (r) =>
            r.fulfill({
              headers: { "Access-Control-Allow-Origin": "*" },
              body:
                r.request().headers().accept === "application/vnd.github.diff"
                  ? patch
                  : JSON.stringify({ title }),
            }),
          );
          await open();
          await p.click("#gitBtn");
          await p.click("#linkBtn");
          await p.getByLabel("Review URL").fill(url);
          await btn("Open diff").click();
          const heading = p.locator("#reviewHead .changeTitle");
          await heading.filter({ hasText: title }).waitFor();
          await p.emulateMedia({ reducedMotion: "reduce" });
          for (const width of [1440, 1001, 821, 721, 521, 390, 320]) {
            await p.setViewportSize({ width, height: 620 });
            const issues = await p.evaluate(() => {
              const result = [];
              for (const el of document.querySelectorAll(
                "#reviewHead,.changeSource,.ld-tools,.patch-row",
              )) {
                if (el.scrollWidth > el.clientWidth + 1)
                  result.push(el.className + " overflow");
              }
              const title = document.querySelector(".changeTitle span");
              if (
                title.clientHeight >
                2 * parseFloat(getComputedStyle(title).lineHeight) + 1
              )
                result.push("more than two lines");
              for (const el of document.querySelectorAll(
                ".closeReview,.changeTitle,.changeSource b,#reviewHead .totals,.ld-tools button",
              )) {
                if (!el.offsetWidth) continue;
                const r = el.getBoundingClientRect();
                if (
                  r.left < 0 ||
                  r.right > innerWidth ||
                  r.bottom > innerHeight ||
                  !el.contains(
                    document.elementFromPoint(
                      r.x + r.width / 2,
                      r.y + r.height / 2,
                    ),
                  )
                )
                  result.push(el.outerHTML.slice(0, 65));
              }
              return result;
            });
            assert.deepEqual(issues, [], String(width));
          }
          await heading.press("Enter");
          assert.equal(await p.locator("#body h3").textContent(), title);
          assert.equal(await p.locator("#body code").textContent(), filePath);
          assert.equal(await p.locator("#body a").getAttribute("href"), url);
          assert.equal(await p.locator("#body img").count(), 0);
          assert.ok(
            await p
              .locator("#body")
              .evaluate((n) => n.scrollWidth <= n.clientWidth),
          );
          await p.keyboard.press("Escape");
          await btn("Mark reviewed").click();
          await btn("Close review").click();
          await p.setViewportSize({ width: 1280, height: 720 });
        },
      );
      await t.test(
        "share only the selected lines as standalone inert mobile HTML",
        async () => {
          await p.setViewportSize({ width: 320, height: 620 });
          await open();
          await p.click("#shareBtn");
          await p.getByLabel("First line").fill("2");
          await p.getByLabel("Last line").fill("2");
          const download = p.waitForEvent("download");
          await btn("Download offline HTML").click();
          const temp = path.join(root, "offline.html");
          await (await download).saveAs(temp);
          const offline = await browser.newPage({
            viewport: { width: 320, height: 620 },
            offline: true,
          });
          await offline.goto(pathToFileURL(temp).href);
          assert.equal(await offline.locator("li").count(), 1);
          assert.match(await offline.locator("#L2").innerText(), /<img/);
          assert.equal(await offline.locator("script,img").count(), 0);
          assert.equal(
            await offline.evaluate(() => document.documentElement.scrollWidth),
            320,
          );
          await offline.close();
        },
      );
      await t.test(
        "confirm the staged snapshot before committing locally",
        async () => {
          await open();
          git("config", "user.name", "Test");
          git("config", "user.email", "test@example.invalid");
          git("add", "new note.txt");
          fs.writeFileSync(path.join(root, "new note.txt"), "later");
          await p.click("#gitBtn");
          await btn("Review staged files").click();
          const message = p.getByLabel("Commit message");
          await message.fill("Save note");
          assert.match(await p.locator("#dialog").innerText(), /new note.txt/);
          assert.match(await p.locator("#dialog").innerText(), /hello/);
          assert.doesNotMatch(await p.locator("#dialog").innerText(), /later/);
          await btn("Commit locally").click();
          await message.waitFor({ state: "hidden" });
          assert.equal(git("log", "-1", "--format=%s"), "Save note\n");
          assert.equal(git("show", "HEAD:new note.txt"), "hello");
        },
      );
      await t.test(
        "warn about hidden changes in status, history and unpushed commits",
        async () => {
          fs.writeFileSync(path.join(root, ".hidden"), "hidden contents");
          await open();
          await p.click("#gitBtn");
          await p.getByText(/changed file is hidden/).waitFor();
          git("add", ".hidden");
          git("commit", "-m", "Hidden change");
          await btn("Commit history").click();
          await p
            .locator("#results button")
            .filter({ hasText: "Hidden change" })
            .click();
          await p
            .locator("#preview")
            .getByText(/1 changed file is hidden/)
            .waitFor();
          assert.doesNotMatch(
            await p.locator("#preview").innerText(),
            /hidden contents|No changes/,
          );
          await open();
          await p.click("#gitBtn");
          await p.getByRole("button", { name: /Unpushed commits/ }).click();
          await p
            .locator("#results button")
            .filter({ hasText: "Hidden change" })
            .click();
          await p
            .locator("#results")
            .getByText(/1 changed file is hidden/)
            .waitFor();
        },
      );
      await t.test(
        "wrap on mobile, dismiss drawers and respect reduced motion",
        async () => {
          await p.emulateMedia({ reducedMotion: "reduce" });
          const longLine = "let text = " + "word ".repeat(60);
          fs.writeFileSync(
            path.join(root, "long.blood"),
            longLine + "\n" + "a\n".repeat(5000) + "pub fn last() {}",
          );
          await p.goto(address + "/?path=long.blood&line=12");
          await p.waitForFunction(() => {
            const active = document.querySelector("#rows .active");
            return (
              active?.dataset.index === "11" &&
              active.getBoundingClientRect().bottom <=
                document.querySelector("#viewer").getBoundingClientRect().bottom
            );
          });
          await p.waitForSelector("#rows code");
          assert.equal(
            await p.locator("#wrapBtn").getAttribute("aria-pressed"),
            "true",
          );
          assert.ok(
            await p
              .locator("#viewer")
              .evaluate((n) => n.scrollWidth <= n.clientWidth),
          );
          await p.click("#browse");
          await p.locator("#files.open").waitFor();
          assert.equal(
            await p
              .locator("#files")
              .evaluate((n) => getComputedStyle(n).transitionDuration),
            "0s",
          );
          await p.click("#scrim", { position: { x: 308, y: 50 } });
          await p.locator("#files").waitFor({ state: "hidden" });
          await p.click("#outlineBtn");
          await p
            .locator("#symbols button")
            .filter({ hasText: "last" })
            .click();
          await p.waitForURL(/line=5002/);
          await p.locator(".line.active").filter({ hasText: "last" }).waitFor();
          assert.ok((await p.locator("#rows .line").count()) < 80);
          assert.equal(await p.evaluate(() => document.body.scrollWidth), 320);
        },
      );
      assert.deepEqual(errors, []);
    },
    ["--git", "--edit"],
  );
});
