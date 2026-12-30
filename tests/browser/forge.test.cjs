const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("../../benchmarks/benchmark.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");

const patch =
  "diff --git a/hello.txt b/hello.txt\n--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-before\n+after\n";
const title = "Updates to <main> and changes in local behavior";
const codeberg = "https://codeberg.org/forgejo/forgejo/pulls/12200";
const bitbucket =
  "https://bitbucket.org/tutorials/markdowndemo/pull-requests/80";
const codebergApi =
  "https://codeberg.org/api/v1/repos/forgejo/forgejo/pulls/12200";
const bitbucketApi =
  "https://api.bitbucket.org/2.0/repositories/tutorials/markdowndemo";
const bitbucketDiff =
  bitbucketApi +
  "/diff/tutorials/markdowndemo:5b6c39df3196%0D59a1e452abc4?from_pullrequest_id=80";

test("public forge reviews omit credentials and use validated endpoints", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-forges-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "hello.txt"), "before");
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const p = await browser.newPage();
  p.setDefaultTimeout(5000);
  const seen = [];
  let bitbucketLink = bitbucketDiff;
  const headers = { "Access-Control-Allow-Origin": "*" };
  await p.context().addCookies([
    { name: "session", value: "private", url: codebergApi },
    { name: "session", value: "private", url: bitbucketApi },
  ]);
  await p.route(/^https:/, async (route) => {
    const url = route.request().url();
    const h = await route.request().allHeaders();
    seen.push([url, h.cookie, h.authorization, h.referer]);
    if (url === codebergApi + ".diff" || url === bitbucketDiff)
      return route.fulfill({ body: patch, headers });
    if (url === codebergApi || url === bitbucketApi + "/pullrequests/80")
      return route.fulfill({
        json: { title, links: { diff: { href: bitbucketLink } } },
        headers,
      });
    return route.abort();
  });
  const btn = (name) => p.getByRole("button", { name, exact: true });
  const check = async (name, url) => {
    await p
      .locator("#reviewHead")
      .filter({ hasText: name + " pull request" })
      .waitFor();
    await p.locator(".changeTitle").filter({ hasText: title }).waitFor();
    assert.equal(await p.locator(".changeSource a").getAttribute("href"), url);
    await p.locator(".ld-add code").filter({ hasText: "after" }).waitFor();
    await btn("Close review").click();
    await p.locator("#rows code").first().waitFor();
  };
  await withServer(
    "./lumen",
    root,
    async ({ address }) => {
      await p.goto(address);
      await check("Codeberg", codeberg);
      const open = async () => {
        await p.click("#linkBtn");
        await p.getByLabel("Review URL").fill(bitbucket + "/?q=bad#diff");
        await btn("Open diff").click();
      };
      await open();
      await check("Bitbucket", bitbucket);
      bitbucketLink = "https://api.github.com/repos/never/request/this";
      await open();
      await p
        .locator("#body [role=alert]")
        .filter({ hasText: /unavailable/ })
        .waitFor();
      assert.deepEqual(
        seen.map((x) => x[0]).sort(),
        [
          codebergApi,
          codebergApi + ".diff",
          bitbucketApi + "/pullrequests/80",
          bitbucketApi + "/pullrequests/80",
          bitbucketDiff,
        ].sort(),
      );
      assert.ok(seen.every(([, ...headers]) => headers.every((h) => !h)));
    },
    ["--pr=" + codeberg],
  );
});
