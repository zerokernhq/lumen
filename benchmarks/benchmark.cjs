// PW=/path/to/playwright node benchmarks/benchmark.cjs [older-lumen] [folder-with-main.go]
const { chromium } = require(process.env.PW || "playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { performance: clock } = require("node:perf_hooks");
const { setTimeout: sleep } = require("node:timers/promises");

const host = "127.0.0.1";
async function freePort() {
  const probe = net.createServer().listen(0, host);
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Never prefetch the shell or prime the server's file index through HTTP.
async function listen(port, start, signal) {
  while (clock.now() - start < 5000) {
    signal.throwIfAborted();
    const socket = net.connect({ host, port });
    try {
      await once(socket, "connect");
      return clock.now() - start;
    } catch (error) {
      if (error.code !== "ECONNREFUSED") throw error;
      await sleep(1);
    } finally {
      socket.destroy();
    }
  }
  throw Error("server did not listen within five seconds");
}

async function withServer(exe, root, task, flags = [], provider = "lumen") {
  const port = await freePort();
  const args =
    provider === "px0"
      ? [
          "-no-open",
          "-no-update",
          "-no-telemetry",
          "-no-agent",
          "-no-lsp",
          "-no-git",
          "-port",
          String(port),
          root,
        ]
      : [root, String(port), ...flags];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-home-"));
  const controller = new AbortController();
  let child;
  try {
    const env = {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: home,
      XDG_CONFIG_HOME: home,
      XDG_CACHE_HOME: home,
    };
    const start = clock.now();
    child = spawn(exe, args, { env, stdio: ["ignore", "ignore", "inherit"] });
    const failed = once(child, "exit").then(([status, signal]) => {
      throw Error(`${exe} exited early (${signal ?? status})`);
    });
    const tcpMs = await Promise.race([
      listen(port, start, controller.signal),
      failed,
    ]);
    return await Promise.race([
      task({ address: `http://${host}:${port}`, pid: child.pid, start, tcpMs }),
      failed,
    ]);
  } finally {
    controller.abort();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const done = once(child, "exit");
      child.kill();
      const force = setTimeout(() => child.kill("SIGKILL"), 1500);
      try {
        await done;
      } finally {
        clearTimeout(force);
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function run(browser, name, exe, dir, expected) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    const selector =
      name === "px0" ? '#rows .row[data-l="1"] > .c' : "#rows .line code";
    const ready = Promise.withResolvers();
    await page.exposeFunction("reportSource", (navigationMs) =>
      ready.resolve({ navigationMs, time: clock.now() }),
    );
    await page.addInitScript(
      ({ selector, expected }) => {
        function check() {
          const code = document.querySelector(selector);
          const rect = code?.getBoundingClientRect();
          if (
            rect?.width &&
            rect.height &&
            rect.bottom > 0 &&
            rect.top < innerHeight &&
            code.checkVisibility() &&
            code.textContent.trim() === expected
          ) {
            // Allow one paint opportunity between observing the text and reporting.
            requestAnimationFrame(() => window.reportSource(performance.now()));
          } else requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      },
      { selector, expected },
    );
    return await withServer(
      exe,
      dir,
      async ({ address, pid, start, tcpMs }) => {
        const response = await page.goto(address + "/?path=main.go&line=1", {
          waitUntil: "commit",
          timeout: 10000,
        });
        if (!response?.ok())
          throw Error(`${name} returned HTTP ${response?.status()}`);
        const timer = setTimeout(
          () =>
            ready.reject(
              Error(`${name} did not display the expected first line`),
            ),
          10000,
        );
        timer.unref();
        const { navigationMs, time } = await ready.promise.finally(() =>
          clearTimeout(timer),
        );
        await sleep(500);
        const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
        const rssKiB = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1]);
        if (!rssKiB) throw Error("cannot read server RSS from Linux procfs");
        return {
          name,
          tcpMs,
          navigationMs,
          launchToCodeMs: time - start,
          rssKiB,
        };
      },
      [],
      name,
    );
  } finally {
    await page.close();
  }
}

function summarize(samples) {
  const result = {};
  for (const key of ["tcpMs", "navigationMs", "launchToCodeMs", "rssKiB"]) {
    const values = samples.map((r) => r[key]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median =
      values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    result[key] = Number(median.toFixed(2));
  }
  return result;
}

async function main() {
  const [previous, checkout] = process.argv.slice(2);
  const n = Number(process.env.RUNS || 15);
  if (!Number.isInteger(n) || n < 1)
    throw Error(
      "usage: RUNS=15 node benchmarks/benchmark.cjs [older-lumen] [folder-with-main.go]",
    );
  const builds = { lumen: "./lumen" };
  if (previous && previous !== "-") builds.previous = previous;
  if (process.env.PX0_BINARY) builds.px0 = process.env.PX0_BINARY;
  const bytes = Object.fromEntries(
    Object.entries(builds).map(([k, file]) => [k, fs.statSync(file).size]),
  );
  const large = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-bench-"));
  let browser;
  try {
    fs.writeFileSync(
      path.join(large, "main.go"),
      "package main\n" +
        "// sample line for large-file navigation\n".repeat(399998) +
        "func finish() {}\n",
    );
    const small = checkout || path.join(large, "small");
    if (!checkout) {
      fs.mkdirSync(small);
      fs.writeFileSync(
        path.join(small, "main.go"),
        "package main\nfunc main() {}\n",
      );
    }
    browser = await chromium.launch({ channel: "chrome" });
    for (const dir of process.env.LARGE_ONLY === "1"
      ? [large]
      : [small, large]) {
      const source = path.join(dir, "main.go");
      const expected = fs.readFileSync(source, "utf8").split("\n", 1)[0].trim();
      if (!expected)
        throw Error("the first line of main.go must contain source");
      const names = Object.keys(builds);
      const runs = [];
      for (let i = -1; i < n; i++) {
        for (const name of names) {
          const sample = await run(browser, name, builds[name], dir, expected);
          if (i >= 0) runs.push(sample);
        }
        names.push(names.shift());
      }
      const medians = Object.fromEntries(
        names.map((name) => [
          name,
          summarize(runs.filter((r) => r.name === name)),
        ]),
      );
      console.log(
        JSON.stringify({
          browser: browser.version(),
          fixture: dir === large ? "400k" : "small",
          sourceBytes: fs.statSync(source).size,
          bytes,
          medians,
          runs,
        }),
      );
    }
  } finally {
    fs.rmSync(large, { recursive: true, force: true });
    await browser?.close();
  }
}
module.exports = { withServer };
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
