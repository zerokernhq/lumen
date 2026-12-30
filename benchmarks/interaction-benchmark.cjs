// PW=/path/to/playwright node benchmarks/interaction-benchmark.cjs [previous-binary]
const { chromium } = require(process.env.PW || "playwright");
const { withServer } = require("./benchmark.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const runs = Number(process.env.RUNS || 5);
if (!Number.isInteger(runs) || runs < 1)
  throw Error("RUNS must be a positive integer");
const seed = "src/group00/file0000.go";
const target = "src/group49/file4999.go";

function fixture(dir) {
  for (let i = 0; i < 5000; i++) {
    const group = path.join(
      dir,
      "src",
      "group" + String(Math.floor(i / 100)).padStart(2, "0"),
    );
    if (i % 100 === 0) fs.mkdirSync(group, { recursive: true });
    fs.writeFileSync(
      path.join(group, "file" + String(i).padStart(4, "0") + ".go"),
      "// source " + i + "\npackage main\n",
    );
  }
}

// Start in the browser's capture phase, excluding Playwright scheduling.
// The next frame after the expected state is paintable is a paint proxy.
function instrument() {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const visible = (node) => {
    const box = node?.getBoundingClientRect();
    return !!(
      box?.width &&
      box.height &&
      box.left < innerWidth &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.bottom > 0 &&
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  window.observeAction = (kind, selector) => {
    window.measurement = new Promise((resolve) => {
      addEventListener(
        kind === "filter" ? "input" : "click",
        async (event) => {
          const start = performance.now();
          const clicked = event.target.closest("summary");
          const before = clicked?.parentElement.offsetHeight;
          let first;
          while (performance.now() - start < 4000) {
            await frame();
            const node = document.querySelector(selector);
            const ready =
              kind === "collapse"
                ? clicked &&
                  !clicked.parentElement.open &&
                  clicked.parentElement.offsetHeight < before
                : visible(node) &&
                  (kind !== "source" ||
                    node.textContent.trim() === "// source 4999");
            if (!ready) continue;
            if (kind === "source" || kind === "expand") {
              const box = node.getBoundingClientRect();
              const front = document.elementFromPoint(
                box.x + 2,
                box.y + box.height / 2,
              );
              if (!node.contains(front)) continue;
            }
            if (first === undefined) {
              await frame();
              first = performance.now() - start;
            }
            if (
              document
                .getAnimations()
                .some(
                  (a) =>
                    a.playState === "running" &&
                    a.effect?.getTiming().iterations !== Infinity,
                )
            )
              continue;
            const tree = document.getElementById("tree");
            resolve({
              first,
              settled: performance.now() - start,
              buttons: tree.querySelectorAll("button").length,
              nodes: tree.querySelectorAll("*").length,
              focus: clicked ? clicked === document.activeElement : null,
            });
            return;
          }
          resolve({ error: kind + " did not settle" });
        },
        { once: true, capture: true },
      );
    });
  };
}

async function sample(page, address, phone) {
  const press = (selector) =>
    phone ? page.tap(selector) : page.click(selector);
  const group = "#tree details details > summary";
  const active = '#tree button[title="' + seed + '"]';
  const hit = '#tree button[title="' + target + '"]';
  const result = {};
  async function measure(kind, selector, action) {
    await page.evaluate(
      ([k, s]) => window.observeAction(k, s),
      [kind, selector],
    );
    await action();
    result[kind] = await page.evaluate(() => window.measurement);
    if (result[kind].error) throw Error(result[kind].error);
  }
  await page.goto(address + "/?path=" + encodeURIComponent(seed));
  await page.waitForSelector(active, { state: "attached" });
  if ((await page.getAttribute("#browse", "aria-pressed")) === "true") {
    await press("#browse");
    await page.waitForSelector("#files", { state: "hidden" });
  }
  await measure("panel", active, () => press("#browse"));
  await page.focus(group);
  await measure("collapse", active, () => press(group));
  await measure("expand", active, () => press(group));
  await measure("filter", hit, () => page.fill("#filter", "file4999.go"));
  await measure("source", "#rows .line code", () => press(hit));
  return result;
}
function summarize(samples) {
  const rows = {};
  for (const key of Object.keys(samples[0])) {
    const values = samples.map((x) => x[key]);
    const stats = (metric) => {
      const times = values.map((x) => x[metric]).sort((a, b) => a - b);
      const midpoint =
        (times[Math.floor((runs - 1) / 2)] + times[Math.floor(runs / 2)]) / 2;
      return [midpoint, times[Math.ceil(0.95 * runs) - 1]].map(
        (v) => +v.toFixed(1),
      );
    };
    rows[key] = {
      firstMs: stats("first"),
      settledMs: stats("settled"),
      treeNodes: Math.max(...values.map((x) => x.nodes)),
      fileButtons: Math.max(...values.map((x) => x.buttons)),
    };
    if (values[0].focus !== null)
      rows[key].focused = values.filter((x) => x.focus).length;
  }
  return rows;
}
async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-interactions-"));
  let browser;
  try {
    fixture(tmp);
    browser = await chromium.launch({ channel: "chrome" });
    const builds = process.argv[2]
      ? { previous: process.argv[2], current: "./lumen" }
      : { current: "./lumen" };
    for (const [build, exe] of Object.entries(builds)) {
      await withServer(exe, tmp, async ({ address }) => {
        for (const phone of [false, true])
          for (const reducedMotion of ["no-preference", "reduce"]) {
            const viewport = phone
              ? { width: 390, height: 844 }
              : { width: 1440, height: 900 };
            const page = await browser.newPage({
              viewport,
              isMobile: phone,
              hasTouch: phone,
              reducedMotion,
            });
            page.setDefaultTimeout(5000);
            try {
              await page.addInitScript(instrument);
              const samples = [];
              for (let i = -1; i < runs; i++) {
                const data = await sample(page, address, phone);
                if (i >= 0) samples.push(data);
              }
              console.log(
                JSON.stringify({
                  build,
                  chrome: browser.version(),
                  viewport,
                  reducedMotion,
                  files: 5000,
                  runs,
                  stats: ["median", "p95"],
                  actions: summarize(samples),
                }),
              );
            } finally {
              await page.close();
            }
          }
      });
    }
  } finally {
    await browser?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
