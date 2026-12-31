"use strict";
/* themes.js */
const $ = (id) => document.getElementById(id);
const launchParams = new URLSearchParams(location.search);
const project = launchParams.get("project");
const projectHeader =
  project && project !== "."
    ? { "X-Lumen-Project": "path=" + encodeURIComponent(project) }
    : {};
if (document.body.hasAttribute("data-shared")) {
  const sharedKey = new URLSearchParams(location.hash.slice(1)).get("access");
  try {
    if (sharedKey) sessionStorage.setItem("lumen:access", sharedKey);
    const key = sharedKey || sessionStorage.getItem("lumen:access");
    if (key) projectHeader["X-Lumen-Access"] = key;
  } catch {
    if (sharedKey) projectHeader["X-Lumen-Access"] = sharedKey;
  }
  if (sharedKey)
    history.replaceState(null, "", location.pathname + location.search);
}
function localAPI(url, options = {}) {
  return fetch(
    url,
    project || projectHeader["X-Lumen-Access"]
      ? { ...options, headers: { ...options.headers, ...projectHeader } }
      : options,
  );
}
function fileURL(path, line) {
  const params = [];
  if (project) params.push("project=" + encodeURIComponent(project));
  if (path) params.push("path=" + encodeURIComponent(path));
  if (line) params.push("line=" + line);
  return params.length ? "?" + params.join("&") : location.pathname;
}
if (project) {
  const home = document.createElement("a");
  home.href = "/";
  home.setAttribute("aria-label", "Projects");
  home.title = "Back to projects";
  const brand = document.querySelector("header strong");
  home.append(...brand.childNodes);
  brand.append(home);
  if (project !== ".") document.title = project + " · Lumen";
}
const viewer = $("viewer"),
  rows = $("rows"),
  filter = $("filter"),
  find = $("find"),
  results = $("results");
const mobile = matchMedia("(max-width:720px)"),
  narrow = matchMedia("(max-width:1000px)");
const main = document.querySelector("main");
const apple = /Mac|iPhone|iPad|iPod/i.test(
  navigator.userAgentData?.platform || navigator.platform,
);
function shortcut(key) {
  return apple
    ? key
        .replace("Ctrl", "⌘")
        .replace("Shift", "⇧")
        .replace("Alt", "⌥")
        .replaceAll(" ", "")
    : key;
}
$("quick").querySelector("kbd").textContent = shortcut("Ctrl P");
for (const el of document.querySelectorAll("[title*='Ctrl+']")) {
  el.title = el.title.replace(/Ctrl\+([A-Z])/g, (_, letter) =>
    shortcut("Ctrl " + letter),
  );
}
const visualArea = window.visualViewport;
function fitKeyboard() {
  const style = document.documentElement.style;
  document.documentElement.classList.toggle(
    "compactDialogs",
    visualArea.height < 420,
  );
  const reduced =
    visualArea.scale === 1 && window.innerHeight - visualArea.height > 70;
  document.documentElement.classList.toggle("keyboardOpen", reduced);
  style.setProperty(
    "--keyboard",
    reduced
      ? Math.max(
          0,
          window.innerHeight - visualArea.height - visualArea.offsetTop,
        ) + "px"
      : "0px",
  );
  style.setProperty("--pan", reduced ? visualArea.offsetTop + "px" : "0px");
}
if (visualArea) {
  visualArea.addEventListener("resize", fitKeyboard);
  visualArea.addEventListener("scroll", fitKeyboard);
  requestAnimationFrame(fitKeyboard);
}
let activeLoads = 0;
function busy() {
  activeLoads++;
  main.setAttribute("aria-busy", "true");
  return () => {
    if (!--activeLoads) main.removeAttribute("aria-busy");
  };
}
const encode = encodeURIComponent;
const base = (path) => path.split("/").at(-1);
const imagePath = (path) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(path);
const markdown = (path) => /\.(md|mdx|markdown|mdown)$/i.test(path);
const previewable = (path) => markdown(path) || /\.[ct]sv$/i.test(path);
let paths = [],
  file = "",
  lines = [],
  current = 0,
  matches = [],
  matchIndex = 0,
  request,
  revision = "",
  height = 23;
let mode = "browse",
  workspace = "",
  notes = [],
  recent = [],
  tabs = [],
  positions = new Map(),
  folded = new Map(),
  visible = null,
  ranges = null;
let stopSearch,
  publicReview = false,
  pullURL = "",
  gitEnabled = false,
  changes = new Map(),
  gitRequest,
  reference = [],
  watching = true,
  loaded = false;
let editable = false,
  agent = "",
  refreshReview,
  returnToPatch;
const scripts = new Map();
function load(name) {
  if (!scripts.has(name)) {
    const script = document.createElement("script");
    script.src = "/" + name + ".js";
    scripts.set(
      name,
      new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = () => {
          scripts.delete(name);
          reject(Error("Module unavailable"));
        };
        document.head.append(script);
      }),
    );
  }
  return scripts.get(name);
}
function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem("lumen:" + key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    localStorage.setItem("lumen:" + key, JSON.stringify(value));
    return true;
  } catch {
    notify("Browser storage unavailable");
    return false;
  }
}
let timer;
function notify(text) {
  clearTimeout(timer);
  $("notice").textContent = text;
  timer = setTimeout(() => ($("notice").textContent = ""), 4200);
}
function element(tag, text, style) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}
function button(text, action) {
  const node = element("button", text);
  node.type = "button";
  node.onclick = action;
  return node;
}
function message(text) {
  $("message").hidden = !text;
  $("message").textContent = text;
}
const icons = {
  split: "columns",
  back: "arrow-left",
  forward: "arrow-right",
  search: "magnifying-glass",
  reload: "arrows-clockwise",
  theme: "moon-stars",
  outline: "tree-view",
  menu: "command",
  target: "crosshair-simple",
  collapse: "arrows-in-line-vertical",
  fold: "caret-double-up",
  goto: "hash",
  note: "chat-text",
  wrap: "arrow-bend-down-left",
  folder: "folder-open",
  branch: "git-pull-request",
  share: "export",
  edit: "pencil-simple",
  plus: "file-plus",
};
function glyph(name, size = 18) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "currentColor");
  svg.dataset.glyph = name;
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#lu-" + name);
  svg.append(use);
  return svg;
}
for (const b of document.querySelectorAll("[data-icon]")) {
  b.setAttribute("aria-label", b.firstChild.textContent.trim());
  if (!b.closest(".rail") && !["quick", "shareBtn", "editBtn"].includes(b.id))
    b.textContent = "";
  b.prepend(glyph(icons[b.dataset.icon] || b.dataset.icon));
}
$("filesBtn").append(glyph("sidebar-simple", 22));
$("access").prepend(glyph("lock-simple", 15));
const selectTheme = setupThemes($("themeSelect"), (theme, light) => {
  $("themeBtn").replaceChildren(glyph(light ? "moon-stars" : "sun-dim"));
  $("themeBtn").title = "Theme: " + theme + " · change theme";
});
$("themeBtn").onclick = () => {
  const theme = document.documentElement.classList.contains("light")
    ? "dark"
    : "light";
  selectTheme(theme);
  notify("Theme: " + theme);
};
function syncPanels() {
  if ($("fixView")) return;
  const left = mobile.matches
    ? $("files").classList.contains("open")
    : !document.body.classList.contains("noFiles");
  const right = narrow.matches
    ? $("outline").classList.contains("open")
    : !document.body.classList.contains("noOutline");
  const overlay = (left && mobile.matches) || (right && narrow.matches);
  if (!left || (right && overlay))
    $("quick").setAttribute("aria-expanded", false);
  $("filesBtn").setAttribute("aria-expanded", left);
  $("filesBtn").title =
    (left ? "Hide" : "Show") + " sidebar (" + shortcut("Ctrl B") + ")";
  $("outlineBtn").setAttribute("aria-expanded", right);
  $("files").inert = !left || (overlay && right);
  $("outline").inert = !right;
  main.inert = overlay;
  document.body.classList.toggle("overlay", overlay);
  for (const b of document.querySelectorAll(".modes button"))
    b.setAttribute("aria-pressed", left && mode === b.id);
}
$("scrim").onclick = () => panels();
mobile.onchange = narrow.onchange = () => panels();
function panels(id) {
  for (const name of ["files", "outline"])
    $(name).classList.toggle("open", name === id);
  syncPanels();
}
function toggle(name, overlay, key) {
  if (overlay.matches) panels($(name).classList.contains("open") ? null : name);
  else {
    write(key, document.body.classList.toggle(key));
    syncPanels();
  }
  render(true);
}
for (const key of ["noFiles", "noOutline"])
  document.body.classList.toggle(key, read(key, false));
syncPanels();
$("filesBtn").onclick = () => toggle("files", mobile, "noFiles");
$("outlineBtn").onclick = () => toggle("outline", narrow, "noOutline");
// Only traverse entries created by this reader. Browser history also includes
// the project picker and pages from outside the workspace.
const visits = [];
let visit = -1,
  sequence = 0;
history.scrollRestoration = "manual";
function updateNavigation() {
  for (const [id, delta, key] of [
    ["back", -1, "←"],
    ["forward", 1, "→"],
  ]) {
    const target = visit >= 0 && visits[visit + delta];
    const control = $(id);
    control.disabled = !target;
    control.title =
      (delta < 0 ? "Back" : "Forward") +
      (target ? " to " + target.path : "") +
      " (" +
      shortcut("Alt " + key) +
      ")";
    control.onclick = () => {
      if (!target) return;
      $("back").disabled = $("forward").disabled = true;
      history.go(delta);
    };
  }
}
function readerScroll() {
  return { top: viewer.scrollTop, left: viewer.scrollLeft };
}
function saveViewport() {
  if (visits[visit] && !viewer.hidden && loaded) {
    visits[visit].scroll = readerScroll();
  }
}
function visitFile(path, line, push) {
  if (visits[visit]?.path === path) return;
  saveViewport();
  const entry = { path, id: performance.timeOrigin + ":" + ++sequence };
  if (push && visit >= 0) {
    visits.length = visit + 1;
    visits.push(entry);
    visit++;
    history.pushState(entry.id, "", fileURL(path, line));
    // Bound the trail independently of the number of files opened.
    if (visits.length > 32) {
      visits.shift();
      visit--;
    }
  } else {
    visits.length = 0;
    visits.push(entry);
    visit = 0;
    history.replaceState(entry.id, "", fileURL(path, line));
  }
  updateNavigation();
}
updateNavigation();
function revealPanel() {
  if (mobile.matches) panels("files");
  else {
    document.body.classList.remove("noFiles");
    panels();
  }
}
function fileIcon(path) {
  const ext = base(path).split(".").pop().toLowerCase();
  const kind = {
    blood: "drop-half",
    md: "book-open-text",
    mdx: "book-open-text",
    json: "brackets-curly",
    ts: "file-ts",
    tsx: "file-ts",
    css: "file-css",
    js: "file-js",
    jsx: "file-js",
    cjs: "file-js",
    py: "file-py",
    rs: "file-rs",
    html: "file-html",
    sql: "file-sql",
    csv: "file-csv",
    txt: "file-text",
    makefile: "gear-six",
  }[ext];
  return glyph(
    typeof kind === "string"
      ? kind
      : imagePath(path)
        ? "file-image"
        : "file-code",
    17,
  );
}
function saveTabs() {
  if (workspace)
    write(workspace + ":session", {
      tabs,
      recent,
      positions: [...positions].slice(-40),
    });
}
$("tabs").addEventListener(
  "wheel",
  (event) => {
    const bar = event.currentTarget;
    if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY)
      return;
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bar.clientWidth : 1;
    const start = bar.scrollLeft;
    bar.scrollLeft += event.deltaY * unit;
    if (bar.scrollLeft !== start) event.preventDefault();
  },
  { passive: false },
);
function tabBar() {
  const bar = $("tabs");
  const previous =
    bar.children.length &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
      ? new Map(
          [...bar.children].map((el) => [el.firstChild.title, el.offsetLeft]),
        )
      : null;
  const list = document.createDocumentFragment();
  for (const path of tabs) {
    const tab = element("div", "", "tab");
    const open = button(
      base(path) + (changes.has(path) ? " · " + changes.get(path) : ""),
      () => openFile(path, positions.get(path) || 1, true),
    );
    open.title = path;
    open.prepend(fileIcon(path));
    const close = button("", () => closeTab(path));
    close.append(glyph("x", 13));
    close.setAttribute("aria-label", "Close " + path);
    tab.append(open, close);
    if (path === file) tab.setAttribute("aria-current", "page");
    list.append(tab);
  }
  bar.replaceChildren(list);
  if (previous && previous.size !== tabs.length) {
    const movement = [...bar.children].map((el) => [
      el,
      previous.get(el.firstChild.title) - el.offsetLeft,
    ]);
    for (const [el, dx] of movement) {
      if (!dx && !Number.isNaN(dx)) continue;
      el.animate?.(
        [
          Number.isNaN(dx)
            ? { opacity: 0, transform: "translateY(5px)" }
            : { transform: "translateX(" + dx + "px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 165, easing: "ease-out" },
      );
    }
  }
  if (tabs.length > 1)
    $("tabs")
      .querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function closeTab(path) {
  const i = tabs.indexOf(path);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (path === file) {
    const next = tabs[Math.min(i, tabs.length - 1)];
    if (next) {
      openFile(next, positions.get(next) || 1, true);
      return;
    }
    request?.abort();
    request = null;
    folded.clear();
    ranges = visible = null;
    matches = [];
    current = 0;
    file = "";
    lines = [];
    loaded = false;
    revision = "";
    history.replaceState(null, "", fileURL());
    visits.length = 0;
    visit = -1;
    updateNavigation();
    sourceView();
    $("symbols").replaceChildren();
    $("path").replaceChildren();
    $("state").textContent =
      $("language").textContent =
      $("total").textContent =
        "";
    resetLayout();
    drawMap();
    $("bar").hidden = true;
    document.title = "Lumen";
    message("Choose a file from Files or Quick open");
    render(true);
    tree();
  }
  tabBar();
  saveTabs();
}
function entry(path, label) {
  const node = button("", () => openFile(path, positions.get(path) || 1, true));
  const text = element("span", base(path));
  const slash = path.lastIndexOf("/");
  if (label === path && slash > 0)
    text.append(element("small", path.slice(0, slash)));
  node.append(fileIcon(path), text);
  node.title = path;
  if (path === file) node.setAttribute("aria-current", "page");
  return node;
}
const expanded = new Set();
function folder(parent, items, prefix) {
  const groups = new Map(),
    files = [];
  for (const path of items) {
    const slash = path.indexOf("/", prefix.length);
    if (slash < 0) {
      files.push(path);
      continue;
    }
    const key = path.slice(0, slash + 1);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(path);
  }
  for (const [key, children] of groups) {
    const dir = element("details", "");
    const heading = element("summary", "");
    heading.title = key;
    heading.append(element("span", key.slice(prefix.length, -1)));
    heading.prepend(glyph("caret-right", 13), glyph("folder", 17));
    dir.append(heading);
    function populate() {
      if (dir.children.length > 1) return;
      const branch = element("div", "");
      folder(branch, children, key);
      dir.append(branch);
    }
    dir.open = file.startsWith(key) || expanded.has(key);
    if (dir.open) populate();
    heading.onclick = () => {
      populate();
      // The native toggle event can arrive a frame after the next keypress.
      heading.nextElementSibling.inert = dir.open;
    };
    dir.ontoggle = () => {
      if (dir.open) {
        expanded.add(key);
        populate();
      } else expanded.delete(key);
      if (heading.nextElementSibling)
        heading.nextElementSibling.inert = !dir.open;
    };
    parent.append(dir);
  }
  const active = files.indexOf(file);
  if (active >= 400) files.unshift(...files.splice(active, 1));
  let offset = 0;
  function more() {
    for (const path of files.slice(offset, offset + 400))
      parent.append(entry(path, path.slice(prefix.length)));
    offset += 400;
    if (offset < files.length) {
      const next = button("Show more files", () => {
        next.remove();
        more();
      });
      parent.append(next);
    }
  }
  more();
}
function tree(quick = false) {
  if (mode !== "browse") return;
  const list = document.createDocumentFragment();
  const q = filter.value.trim().toLowerCase();
  if (q || quick) {
    const hits = [];
    let total = 0;
    for (const path of paths) {
      const name = path.toLowerCase();
      if (q.endsWith("/") && !name.startsWith(q)) continue;
      let pos = -1;
      for (const c of q) {
        pos = name.indexOf(c, pos + 1);
        if (pos < 0) break;
      }
      if (q && pos < 0) continue;
      total++;
      const r = recent.indexOf(path);
      const rank = (name.includes(q) ? 0 : 5000) + (r < 0 ? 100 : r) + pos;
      if (hits.length === 100 && hits[99].rank <= rank) continue;
      let i = hits.length;
      while (i && hits[i - 1].rank > rank) i--;
      hits.splice(i, 0, { path, rank });
      if (hits.length > 100) hits.pop();
    }
    for (const { path } of hits) list.append(entry(path, path));
    if (!hits.length) list.append(element("p", "No files found"));
    else if (total > hits.length)
      list.append(
        element("p", "Showing 100 of " + formatCount(total) + " files"),
      );
  } else folder(list, paths, "");
  $("tree").replaceChildren(list);
  $("tree")
    .querySelector("[aria-current]")
    ?.scrollIntoView({ block: "nearest" });
}
filter.oninput = () => tree();
filter.onkeydown = (e) => {
  if (!e.isComposing && e.key === "Enter")
    $("tree").querySelector("button")?.click();
  if (e.key === "ArrowDown") $("tree").querySelector("button,summary")?.focus();
};
$("tree").onkeydown = (e) => {
  const heading = e.target.closest("summary");
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    if (e.key === "ArrowRight") {
      if (!heading) return;
      if (!heading.parentElement.open) heading.click();
      else heading.nextElementSibling?.querySelector("button,summary")?.focus();
    } else if (heading?.parentElement.open) heading.click();
    else {
      const item = heading?.parentElement || e.target;
      item.parentElement.closest("details")?.querySelector("summary").focus();
    }
    return;
  }
  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    const entries = Array.from(
      $("tree").querySelectorAll("button,summary"),
    ).filter((b) => !b.closest("[inert]") && b.offsetHeight);
    entries[
      entries.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)
    ]?.focus();
  }
};
$("collapse").onclick = () => {
  expanded.clear();
  for (const d of $("tree").querySelectorAll("details")) d.open = false;
};
$("revealBtn").onclick = () => {
  filter.value = "";
  side("browse");
  tree();
};
$("quick").onclick = () => {
  if ($("quick").getAttribute("aria-expanded") === "true") {
    filter.value = "";
    tree();
    $("quick").setAttribute("aria-expanded", false);
    if (mobile.matches) panels();
    else viewer.focus();
    return;
  }
  revealPanel();
  side("browse");
  $("quick").setAttribute("aria-expanded", true);
  tree(true);
  filter.focus();
  filter.select();
};
async function side(id, openingReview = false) {
  stopSearch?.();
  stopSearch = null;
  mode = id;
  results.classList.toggle("noteList", id === "notesBtn");
  $("quick").setAttribute("aria-expanded", false);
  for (const node of document.querySelectorAll(".modes button"))
    node.setAttribute("aria-pressed", String(node.id === id));
  const browse = id === "browse";
  $("tree").hidden = filter.hidden = $("collapse").hidden = !browse;
  $("sectionName").textContent = browse ? "Files" : $(id).textContent;
  $("newBtn").hidden = !browse || !editable;
  $("revealBtn").hidden = !browse;
  $("patchTools").hidden = id !== "gitBtn" || !$("patchBtn").onclick;
  results.hidden = browse;
  results.replaceChildren();
  if (browse) {
    tree();
    return;
  }
  if (id === "notesBtn") {
    showNotes();
    return;
  }
  if (id === "gitBtn") {
    if (returnToPatch) returnToPatch();
    else if (!openingReview) await showGit();
    return;
  }
  try {
    await load("search");
    if (mode === id && !$("files").inert)
      stopSearch = window.workspaceSearch(results, paths, openFile);
  } catch {
    results.textContent = "Search unavailable";
  }
}
for (const b of document.querySelectorAll(".modes button"))
  b.onclick = () => {
    if (mode === b.id && !$("files").inert) {
      toggle("files", mobile, "noFiles");
      return;
    }
    revealPanel();
    side(b.id);
  };
const codeTokens =
  /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(\b(?:as|assert|async|await|break|case|class|const|continue|def|defer|else|enum|export|fails|false|fn|for|from|func|function|if|impl|import|in|interface|let|loop|match|move|mut|namespace|needs|new|null|package|priv|provide|pub|return|struct|switch|test|true|type|var|while)\b)|(\b\d+(?:\.\d+)?\b)|(\b\w+(?=\())/;
function syntax(comments) {
  return new RegExp("(" + comments.source + ")|" + codeTokens.source, "g");
}
const token = syntax(/\/\/.*|#.*/);
const cssToken = syntax(/\/\*.*?\*\//);
const sqlToken = syntax(/--.*/);
function paint(code, text) {
  if (text.length > 4096) {
    code.textContent = text;
    return;
  }
  let cursor = 0;
  const pattern = /\.s?css$/i.test(file)
    ? cssToken
    : /\.sql$/i.test(file)
      ? sqlToken
      : token;
  for (const part of text.matchAll(pattern)) {
    const kind = part[1]
      ? "comment"
      : part[2]
        ? "str"
        : part[3]
          ? "kw"
          : part[4]
            ? "num"
            : "fn";
    code.append(text.slice(cursor, part.index), element("span", part[0], kind));
    cursor = part.index + part[0].length;
  }
  code.append(text.slice(cursor));
}

// Track the extra height of measured wrapped rows in a Fenwick tree.
// Unvisited lines cost one row until the browser lays them out.
let extra = null;
function offsetOf(n) {
  let y = n * height;
  if (extra) for (; n > 0; n -= n & -n) y += extra[n];
  return y;
}
function rowAt(y) {
  if (!extra) return Math.max(0, Math.floor(y / height));
  let lo = 0,
    hi = extra.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (offsetOf(mid) <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
function resetLayout() {
  const count = (visible || lines).length;
  const wrap = read("wrap", mobile.matches);
  $("wrapBtn").setAttribute("aria-pressed", wrap);
  viewer.classList.toggle("wrapped", wrap);
  extra = wrap && count ? new Int32Array(count + 1) : null;
  $("space").style.height = count * height + "px";
}
function measureRows(first) {
  if (!extra || !viewer.clientHeight) return;
  const anchor = rowAt(viewer.scrollTop),
    prev = offsetOf(anchor);
  let n = first;
  for (const child of rows.children) {
    const delta = child.offsetHeight - (offsetOf(n + 1) - offsetOf(n));
    if (delta)
      for (let j = n + 1; j < extra.length; j += j & -j) extra[j] += delta;
    n++;
  }
  const shift = offsetOf(anchor) - prev;
  $("space").style.height = offsetOf(extra.length - 1) + "px";
  if (shift) viewer.scrollTop += shift;
}
function reflow() {
  if (viewer.hidden) return;
  const anchor = rowAt(viewer.scrollTop);
  resetLayout();
  viewer.scrollTop = offsetOf(anchor);
  render(true);
  updateMap();
}
$("wrapBtn").onclick = () => {
  write("wrap", $("wrapBtn").getAttribute("aria-pressed") !== "true");
  reflow();
};
let lastWidth = 0;
new ResizeObserver(() => {
  if (!viewer.clientWidth || lastWidth === viewer.clientWidth) return;
  lastWidth = viewer.clientWidth;
  if (extra || read("wrap", mobile.matches)) {
    const selected = rows.querySelector(".active");
    const inView =
      selected &&
      selected.offsetTop + rows.offsetTop >= viewer.scrollTop &&
      selected.offsetTop + rows.offsetTop <
        viewer.scrollTop + viewer.clientHeight;
    reflow();
    if (inView && !viewer.hidden) jump(current);
  }
}).observe(viewer);
function remap() {
  visible = null;
  if (folded.size) {
    visible = [];
    for (let i = 0; i < lines.length; i++) {
      visible.push(i);
      if (folded.has(i)) i = folded.get(i);
    }
  }
  resetLayout();
}
function lineLabel(note) {
  return note.line + (note.endLine > note.line ? "–" + note.endLine : "");
}

let selectedSource;
const sourceActions = element("div", "");
sourceActions.id = "sourceActions";
const selectionLabel = element("span", "");
const dismissSelection = button("", () => {
  showSelection(null);
  viewer.focus();
});
dismissSelection.setAttribute("aria-label", "Clear selection");
dismissSelection.append(glyph("x", 16));
async function copyText(text, label, success) {
  try {
    await navigator.clipboard.writeText(text);
    notify(success);
  } catch {
    // Browsers can disable clipboard access on a phone using a LAN link.
    if ($("dialog").open) return;
    const body = modal("Copy manually");
    const area = element("textarea", "");
    area.setAttribute("aria-label", label);
    area.readOnly = true;
    area.value = text;
    body.append(
      element("p", "Use your device’s copy action on the selected text."),
      area,
    );
    area.focus();
    area.select();
  }
}
const copySource = button("Copy", () =>
  copyText(selectedLines().join("\n"), "Selected code", "Code copied"),
);
copySource.title = shortcut("Ctrl C");
sourceActions.append(dismissSelection, selectionLabel, copySource);
$("tools").prepend(sourceActions);
$("noteBtn").append(element("span", "Note"));
for (const target of [$("tools"), $("shareBtn")])
  target.addEventListener("mousedown", (e) => {
    if (selectedSource) e.preventDefault();
  });

function showSelection(next) {
  if (!next && !selectedSource) return;
  if (!next && selectedSource.range && rows.contains(getSelection().anchorNode))
    getSelection().removeAllRanges();
  if (
    next?.range &&
    selectedSource?.line === next.line &&
    selectedSource.endLine === next.endLine
  ) {
    selectedSource = next;
    return;
  }
  selectedSource = next;
  $("tools").classList.toggle("selecting", !!next);
  if (next) selectionLabel.textContent = "L" + lineLabel(next);
  for (const row of rows.children)
    row.classList.toggle("inSelection", includesRow(next, +row.dataset.index));
}
function includesRow(selection, index) {
  return (
    !!selection && index >= selection.line - 1 && index < selection.endLine
  );
}
function selectLines(anchor, index) {
  jump(index);
  viewer.focus({ preventScroll: true });
  showSelection({
    anchor,
    line: Math.min(anchor, current) + 1,
    endLine: Math.max(anchor, current) + 1,
  });
}
function sourceRow(node) {
  return (
    node.nodeType === Node.TEXT_NODE ? node.parentElement : node
  ).closest?.("#rows .line");
}
document.addEventListener("selectionchange", () => {
  const sel = getSelection();
  if (!sel.isCollapsed && sel.rangeCount && !viewer.hidden && loaded) {
    const range = sel.getRangeAt(0);
    const first = sourceRow(range.startContainer);
    const last = sourceRow(range.endContainer);
    if (first && last)
      return showSelection({
        line: +first.dataset.index + 1,
        endLine: +last.dataset.index + 1,
        range,
      });
  }
  if (selectedSource?.range) showSelection(null);
});
// DOM selections also span gutter buttons and syntax spans. Read the actual
// source between the two character offsets, including empty and folded lines.
function selectedLines() {
  const { line, endLine, range } = selectedSource;
  const block = lines.slice(line - 1, endLine);
  if (range) {
    const offset = (node, pos) => {
      const code = sourceRow(node).querySelector("code");
      const prefix = document.createRange();
      prefix.selectNodeContents(code);
      if (!code.contains(node))
        return prefix.comparePoint(node, pos) < 0 ? 0 : code.textContent.length;
      prefix.setEnd(node, pos);
      return prefix.toString().length;
    };
    block[block.length - 1] = block
      .at(-1)
      .slice(0, offset(range.endContainer, range.endOffset));
    block[0] = block[0].slice(offset(range.startContainer, range.startOffset));
  }
  return block;
}
viewer.addEventListener("copy", (e) => {
  if (!selectedSource || !e.clipboardData) return;
  e.clipboardData.setData("text/plain", selectedLines().join("\n"));
  e.preventDefault();
});
viewer.addEventListener("keydown", (e) => {
  if (
    e.shiftKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    ["ArrowDown", "ArrowUp"].includes(e.key) &&
    loaded &&
    lines.length
  ) {
    e.preventDefault();
    selectLines(
      selectedSource?.anchor ?? current,
      current + (e.key === "ArrowDown" ? 1 : -1),
    );
  }
});
rows.addEventListener("click", (e) => {
  if (
    e.target.closest("code") &&
    selectedSource &&
    !selectedSource.range &&
    getSelection().isCollapsed
  )
    showSelection(null);
});

function render(force = false) {
  const first = Math.max(0, rowAt(viewer.scrollTop) - 8);
  const end = Math.min(
    (visible || lines).length,
    first + Math.ceil(viewer.clientHeight / height) + 17,
  );
  if (
    !force &&
    rows.dataset.first === String(first) &&
    rows.dataset.end === String(end)
  )
    return;
  // Leave overlapping lines attached, preserving selections while scrolling.
  const previousFirst = Number(rows.dataset.first);
  const previousEnd = Number(rows.dataset.end);
  const overlap = !force && first < previousEnd && end > previousFirst;
  if (overlap) {
    for (let i = previousFirst; i < first; i++) rows.firstChild.remove();
    for (let i = end; i < previousEnd; i++) rows.lastChild.remove();
  }
  rows.dataset.first = first;
  rows.dataset.end = end;
  const before = document.createDocumentFragment();
  const fragment = document.createDocumentFragment();
  const markSymbol = scripts.has("lsp") ? window.lspMark : null;
  for (let slot = first; slot < end; slot++) {
    const i = visible ? visible[slot] : slot;
    if (overlap && slot >= previousFirst && slot < previousEnd) continue;
    const row = element("div", "", "line" + (i === current ? " active" : ""));
    row.dataset.index = i;
    const code = element("code", "");
    const hit = matches[matchIndex];
    if (hit?.i === i) {
      const text = lines[i];
      code.append(
        text.slice(0, hit.pos),
        element("mark", text.slice(hit.pos, hit.pos + hit.length)),
        text.slice(hit.pos + hit.length),
      );
    } else paint(code, lines[i]);
    if (includesRow(selectedSource, i)) row.classList.add("inSelection");
    const number = button(i + 1, (event) => {
      const touch = event.pointerType === "touch" || mobile.matches;
      if (
        event.shiftKey ||
        (touch && (!note || selectedSource?.anchor != null))
      )
        return selectLines(
          selectedSource?.anchor ?? (event.shiftKey ? current : i),
          i,
        );
      jump(i);
      viewer.focus({ preventScroll: true });
      if (note) editNote(note);
    });
    number.title = "Select line · Shift-click to extend";
    const note = notes.find(
      (n) => !n.patch && n.path === file && n.line === i + 1,
    );
    if (note) {
      if (!note.resolved) number.className = "annotated";
      number.title = noteLabel(note);
      if (noteChanged(note)) number.append("!");
    }
    if (
      notes.some(
        (n) =>
          !n.patch &&
          !n.resolved &&
          n.path === file &&
          n.line <= i &&
          n.endLine >= i + 1,
      )
    )
      row.classList.add("noteRange");
    markSymbol?.(i, number);
    row.append(number, code);
    if (folded.has(i)) {
      const b = button("… " + (folded.get(i) - i) + " lines", () => {
        folded.delete(i);
        remap();
        jump(i);
      });
      b.className = "folded";
      row.append(b);
    }
    if (overlap && slot < previousFirst) before.append(row);
    else fragment.append(row);
  }
  rows.style.top = offsetOf(first) + "px";
  if (overlap) {
    rows.prepend(before);
    rows.append(fragment);
  } else rows.replaceChildren(fragment);
  if (extra) measureRows(first);
}
function renderReference() {
  const view = $("reference"),
    start = Math.max(0, Math.floor(view.scrollTop / height) - 6);
  const fragment = document.createDocumentFragment();
  const end = Math.min(
    reference.length,
    start + Math.ceil(view.clientHeight / height) + 14,
  );
  for (let i = start; i < end; i++) {
    const row = element("div", "", "line"),
      code = element("code", "");
    paint(code, reference[i]);
    row.append(element("span", i + 1, "number"), code);
    fragment.append(row);
  }
  $("pinRows").style.top = start * height + "px";
  $("pinRows").replaceChildren(fragment);
}
$("reference").onscroll = renderReference;
$("splitBtn").onclick = () => {
  if (!$("pin").hidden) return $("unpin").click();
  if (!loaded || !lines.length) return notify("Open source first");
  reference = lines;
  $("splitBtn").setAttribute("aria-pressed", "true");
  $("pin").hidden = false;
  $("pinName").textContent = file + " · snapshot";
  $("pinSpace").style.height = height * reference.length + "px";
  $("reference").scrollTop = viewer.scrollTop;
  renderReference();
  render(true);
};
$("unpin").onclick = () => {
  reference = [];
  $("splitBtn").setAttribute("aria-pressed", "false");
  $("pin").hidden = true;
  $("pinRows").replaceChildren();
  render(true);
};
viewer.onscroll = () => {
  const i = rowAt(viewer.scrollTop);
  trackSymbol(visible ? (visible[i] ?? current) : i);
  render();
  updateMap();
};
window.onresize = () => {
  render(true);
  if (reference.length) renderReference();
  drawMap();
};
function zoom(size) {
  const first = rowAt(viewer.scrollTop);
  size = Math.max(10, Math.min(21, size));
  height = size + 9;
  document.documentElement.style.setProperty("--row", height + "px");
  document.documentElement.style.setProperty("--size", size + "px");
  $("zoom").textContent = Math.round((size * 100) / 14) + "%";
  remap();
  viewer.scrollTop = offsetOf(first);
  $("pinSpace").style.height = height * reference.length + "px";
  window.onresize();
  write("size", size);
}
$("zoom").onclick = () => zoom(14);
viewer.onwheel = (e) => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    zoom(height - 9 - Math.sign(e.deltaY));
  }
};
function formatCount(n) {
  return n < 1000 ? String(n) : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
let lineTimer,
  nextLineUpdate = 0;
function updateLineURL() {
  clearTimeout(lineTimer);
  if (!file) return;
  const url = fileURL(file, current + 1);
  if (location.search === url) return;
  const delay = nextLineUpdate - performance.now();
  if (delay > 0) {
    lineTimer = setTimeout(updateLineURL, delay);
    return;
  }
  nextLineUpdate = performance.now() + 400;
  try {
    history.replaceState(history.state, "", url);
  } catch (error) {
    // Browsers may rate-limit history writes. Keep scrolling and rendering.
    if (error.name !== "SecurityError") throw error;
  }
}
function jump(i) {
  showSelection(null);
  if (!lines.length) return;
  current = Math.max(0, Math.min(lines.length - 1, i));
  for (const [start, end] of folded)
    if (start < current && current <= end) folded.delete(start);
  if (visible && !visible.includes(current)) remap();
  $("state").textContent =
    "Line " + (current + 1) + " of " + formatCount(lines.length);
  const slot = visible ? visible.indexOf(current) : current;
  const top = offsetOf(slot);
  if (
    top < viewer.scrollTop ||
    top + height > viewer.scrollTop + viewer.clientHeight
  )
    viewer.scrollTop = Math.max(0, top - viewer.clientHeight / 3);
  if (file) {
    positions.set(file, current + 1);
    updateLineURL();
  }
  render(true);
  if (extra) {
    const measured = offsetOf(slot);
    if (
      measured < viewer.scrollTop ||
      measured + height > viewer.scrollTop + viewer.clientHeight
    ) {
      viewer.scrollTop = Math.max(0, measured - viewer.clientHeight / 3);
      render();
    }
  }
  trackSymbol(current);
}
async function fold() {
  if (!loaded || !lines.length || viewer.hidden) return;
  if (lines.length > 100000)
    return notify("Folding is limited to 100,000 lines");
  const active = request;
  await load("views");
  if (request !== active) return;
  ranges ??= Views.foldRanges(lines, file);
  let start = -1;
  for (const [a, b] of ranges)
    if (a <= current && b >= current && a > start) start = a;
  if (start < 0) return notify("No foldable block here");
  if (folded.has(start)) folded.delete(start);
  else folded.set(start, ranges.get(start));
  remap();
  drawMap();
  jump(start);
}
$("foldBtn").onclick = fold;
function sourceView() {
  showSelection(null);
  document.body.classList.remove("reviewing");
  refreshReview = returnToPatch = null;
  $("reviewHead").replaceChildren();
  $("reviewAside").replaceChildren();
  $("outlineBtn").setAttribute("aria-label", "Toggle outline");
  $("reviewHead").hidden = $("reviewAside").hidden = true;
  $("outlineBtn").title = "Toggle outline";
  if (!$("preview").hidden) window.Views?.dispose();
  $("preview").hidden = true;
  $("preview").replaceChildren();
  viewer.hidden = false;
  drawMap();
  $("previewBtn").hidden = !previewable(file);
  $("previewBtn").textContent = "Preview";
}
async function preview() {
  if (!loaded && !imagePath(file) && $("preview").hidden)
    return notify("Wait for the file to finish loading");
  if (!$("preview").hidden) {
    sourceView();
    render(true);
    return;
  }
  const active = request;
  try {
    await load("views");
    if (active !== request) return;
    styles("views");
    const target = $("preview");
    Views.render(target, file, lines.join("\n"));
    target.hidden = false;
    viewer.hidden = true;
    drawMap();
    target.scrollTop = 0;
    $("previewBtn").textContent = "Source";
    $("bar").hidden = true;
  } catch (error) {
    notify(error.message);
  }
}
$("previewBtn").onclick = preview;
function symbol(name, line, type) {
  const node = button("", () => {
    panels();
    if (markdown(file) && !$("preview").hidden) {
      const heading = $("preview").querySelector('[data-line="' + line + '"]');
      if (heading) {
        heading.scrollIntoView({ block: "start" });
        return;
      }
    }
    sourceView();
    jump(line);
    viewer.focus();
  });
  node.append(element("span", name));
  node.dataset.line = line;
  node.dataset.number = line + 1;
  node.prepend(
    glyph(
      type === "Heading"
        ? "hash"
        : /^(fn|func|def|function)$/.test(type)
          ? "function"
          : /^(struct|interface|class|type)$/.test(type)
            ? "cube"
            : "stack-simple",
      16,
    ),
  );
  node.title = type + " " + name + " · " + (line + 1);
  if (!/^(fn|func|def|function)$/.test(type)) node.dataset.type = "";
  return node;
}
let activeSymbol;
function trackSymbol(sourceLine) {
  const buttons = $("symbols").children;
  let lo = 0,
    hi = buttons.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(buttons[mid].dataset.line) <= sourceLine) lo = mid + 1;
    else hi = mid;
  }
  const next = buttons[lo - 1];
  if (next === activeSymbol) return;
  activeSymbol?.removeAttribute("aria-current");
  activeSymbol = next;
  next?.setAttribute("aria-current", "location");
}
async function outline(active) {
  const list = document.createDocumentFragment();
  if (markdown(file)) {
    await load("views");
    if (active !== request) return;
    for (const item of Views.headings(lines).slice(0, 500)) {
      const node = symbol(item.name, item.line, "Heading");
      node.style.paddingLeft = item.level * 8 + "px";
      list.append(node);
    }
  } else {
    const declaration =
      /^\s*(?:(?:pub|priv|export|default|async|static|linear)\s+)*(fn|func|def|function|class|enum|struct|type|interface|namespace|service|layer|trait|const|let|var)\s+(?:\([^)]*\)\s*)?([\w.]+)/;
    for (let i = 0; i < lines.length; i++) {
      if (i > 0 && i % 30000 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (request !== active) return;
      }
      const part = declaration.exec(lines[i]);
      if (!part || (/^\s/.test(lines[i]) && /^(let|var|const)$/.test(part[1])))
        continue;
      list.append(symbol(part[2], i, part[1]));
      if (list.childElementCount === 500) break;
    }
  }
  const count = list.childElementCount;
  $("total").textContent = count === 500 ? "500+" : count;
  if (!count) list.append(element("p", "No symbols found"));
  $("symbols").replaceChildren(list);
  trackSymbol(current);
}
$("symbolFilter").oninput = (e) => {
  for (const b of $("symbols").children)
    b.hidden = !b.textContent
      .toLowerCase()
      .includes(e.target.value.toLowerCase());
};
$("symbolFilter").onkeydown = (e) => {
  if (!e.isComposing && e.key === "Enter")
    $("symbols").querySelector("button:not([hidden])")?.click();
};
function moveMatch(delta) {
  if (matches.length) {
    matchIndex = (matchIndex + delta + matches.length) % matches.length;
    jump(matches[matchIndex].i);
    rows
      .querySelector("mark")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  } else render(true);
  $("count").textContent = find.value
    ? (matches.length ? matchIndex + 1 : 0) +
      " / " +
      matches.length +
      (matches.length === 10000 ? "+" : "")
    : "";
}
function search() {
  matches = [];
  matchIndex = 0;
  if (find.value) {
    const re = new RegExp(
      find.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "gi",
    );
    outer: for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      re.lastIndex = 0;
      for (const m of lines[i].matchAll(re)) {
        matches.push({ i, pos: m.index, length: m[0].length });
        if (matches.length === 10000) break outer;
      }
    }
  }
  moveMatch(0);
}
find.oninput = search;
find.onkeydown = (e) => {
  if (!e.isComposing && e.key === "Enter") moveMatch(e.shiftKey ? -1 : 1);
};
$("prev").onclick = () => moveMatch(-1);
$("next").onclick = () => moveMatch(1);
$("close").onclick = () => {
  $("bar").hidden = true;
  find.value = "";
  search();
  viewer.focus();
};
$("findBtn").onclick = () => {
  if (!$("bar").hidden) return $("close").click();
  panels();
  sourceView();
  $("bar").hidden = false;
  find.focus();
  find.select();
  render(true);
};
function modal(name, kind = "results", icon = "code-simple") {
  $("dialog").dataset.kind = kind;
  $("heading").replaceChildren(glyph(icon, 21), element("span", name));
  $("body").replaceChildren();
  $("body").scrollTop = 0;
  $("form").onsubmit = (e) => e.preventDefault();
  $("dialog").showModal();
  return $("body");
}
function dialogActions(...buttons) {
  const row = element("div", "", "dialogActions");
  row.append(...buttons);
  return row;
}
$("dismiss").onclick = () => $("dialog").close();
function go() {
  if (!lines.length) return;
  const body = modal("Go to line", "jump", "hash"),
    input = element("input", "");
  input.type = "number";
  input.inputMode = "numeric";
  input.enterKeyHint = "go";
  input.min = 1;
  input.max = lines.length;
  input.required = true;
  input.value = current + 1;
  input.setAttribute("aria-label", "Line number");
  const submit = element("button", "Go", "action");
  submit.append(glyph("arrow-bend-down-left", 16));
  const range = element("p", "Line 1 to " + formatCount(lines.length));
  range.id = "lineRange";
  input.setAttribute("aria-describedby", range.id);
  body.append(range, input, submit);
  input.focus();
  input.select();
  $("form").onsubmit = (e) => {
    e.preventDefault();
    $("dialog").close();
    sourceView();
    jump(input.valueAsNumber - 1);
  };
}
$("gotoBtn").onclick = $("state").onclick = go;
let unresolvedOnly = false;
async function batchNotes() {
  if (proposal) return reviewFix(proposal);
  try {
    await load("actions");
    if (!proposal && !$("dialog").open) chooseBatch();
  } catch {
    notify("Could not load agent tools");
  }
}
function commandSnippet(label, command) {
  const block = element("div", "", "commandSnippet");
  const code = element("code", "");
  // Keep short flags together without changing the text copied into a shell.
  for (const token of command.split(/(\s+)/))
    code.append(token.startsWith("--") ? element("span", token) : token);
  const copy = button("Copy", async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      copy.textContent = "Copied";
    } catch {
      window.getSelection()?.selectAllChildren(code);
      copy.textContent = "Selected";
    }
    setTimeout(() => (copy.textContent = "Copy"), 1800);
  });
  copy.setAttribute(
    "aria-label",
    label ? "Copy " + label + " command" : "Copy command",
  );
  copy.setAttribute("aria-live", "polite");
  block.append(element("span", label || "Terminal"), copy, code);
  return block;
}
function commandHelp(title, ...items) {
  const help = element("details", "", "commandHelp");
  const body = element("div", "", "commandBody");
  body.append(...items);
  help.append(element("summary", title), body);
  return help;
}
function noteChanged(note) {
  return (
    !note.patch && note.path === file && revision && note.revision !== revision
  );
}
function noteLabel(note) {
  return (noteChanged(note) ? "File changed · " : "") + note.text;
}
function showNotes() {
  const add = button("Add a note", addNote);
  add.prepend(glyph("note-pencil", 16));
  add.className = "panelAction";
  results.replaceChildren(
    document.body.classList.contains("reviewing")
      ? element("p", "Select a line number in the diff to add a review note.")
      : add,
  );
  if (agent && !proposal && notes.some((n) => !n.resolved && !n.patch))
    results.append(button("Batch fixes", batchNotes));
  if (notes.some((n) => n.resolved)) {
    const toggle = button(
      unresolvedOnly ? "Show all notes" : "Hide resolved",
      () => {
        unresolvedOnly = !unresolvedOnly;
        showNotes();
      },
    );
    toggle.setAttribute("aria-pressed", unresolvedOnly);
    results.append(toggle);
  }
  for (const note of notes) {
    if (note.resolved && unresolvedOnly) continue;
    const b = button(
      (note.resolved ? "Resolved · " : "") +
        (note.patch ? "Patch · " : "") +
        note.path +
        ":" +
        lineLabel(note) +
        " · " +
        noteLabel(note),
      () =>
        note.patch ? editNote(note) : openFile(note.path, note.line, true),
    );
    b.className = "noteText";
    results.append(
      b,
      button(fixLabel(note) || "Edit note", () => editNote(note)),
    );
  }
  if (!notes.length)
    results.append(
      element("p", "Notes stay in this browser for this workspace."),
    );
  else results.append(button("Export notes", () => downloadNotes(notes)));
  const previous = workspace.split("-").slice(0, 3).join("-");
  if (workspace && !read(workspace + ":restored", false)) {
    const earlier = read(previous + ":notes", []);
    if (earlier.length)
      results.append(
        button("Restore earlier notes", () => restoreNotes(earlier)),
      );
  }
  if (!agent && !document.body.hasAttribute("data-shared")) {
    const windows = /^Win/i.test(
      navigator.userAgentData?.platform || navigator.platform,
    );
    const help = commandHelp(
      "Connect a coding agent",
      element(
        "p",
        "Run in a trusted project using " +
          (windows ? "PowerShell" : "your shell") +
          ". Local clients can edit files and send excerpts to your agent at your expense.",
      ),
    );
    for (const name of ["Codex", "Claude"]) {
      const cli = name.toLowerCase();
      const setting = "LUMEN_" + name.toUpperCase();
      const setup = windows
        ? `$env:${setting} = (Get-Command ${cli}.exe -ErrorAction Stop).Source; `
        : `${setting}="$(command -v ${cli})" `;
      help.lastElementChild.append(
        commandSnippet(name, setup + "lumen . --edit --agent=" + cli),
      );
    }
    results.append(help);
  }
}
function nextNote(back) {
  const list = notes
    .filter((n) => !n.patch && !n.resolved && n.path === file)
    .sort((a, b) => a.line - b.line);
  if (!list.length) return notify("No open notes in this file");
  if (back) list.reverse();
  const n =
    list.find((n) => (back ? n.line < current + 1 : n.line > current + 1)) ||
    list[0];
  sourceView();
  jump(n.line - 1);
  notify(noteLabel(n).slice(0, 100));
}
function downloadNotes(items) {
  const url = URL.createObjectURL(
    new Blob(
      [
        JSON.stringify(
          items,
          (key, value) => (key === "revision" ? undefined : value),
          2,
        ),
      ],
      { type: "application/json" },
    ),
  );
  const a = element("a", "");
  a.download = "lumen-notes.json";
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
let proposal;
$("dialog").addEventListener("close", () => {
  if (
    !$("dialog").open &&
    proposal?.panel.isConnected &&
    !$("fixView") &&
    (proposal.error || proposal.send)
  ) {
    proposal = undefined;
    if (mode === "notesBtn") showNotes();
    refreshReview?.();
  }
});
const patchContexts = new WeakMap();
function fixLabel(note) {
  if (proposal?.note !== note) return "";
  if (proposal.error) return "Review error";
  return proposal.body !== undefined ? "Review fix" : "View request";
}
// A save changes one location, never a snapshot of the other tabs' notes.
function noteKey(note) {
  return (
    workspace +
    ":note:" +
    JSON.stringify([
      note.path,
      note.line,
      note.endLine || note.line,
      note.patch,
      note.fingerprint,
      note.head,
      !!note.removed,
    ])
  );
}
function storedNotes() {
  const prefix = "lumen:" + workspace + ":note:";
  // Preserve references held by pending suggestions and patch contexts.
  const known = new Map(notes.map((note) => [JSON.stringify(note), note]));
  try {
    const next = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const note = read(key.slice("lumen:".length), null);
      if (note) next.push(known.get(JSON.stringify(note)) || note);
    }
    return next;
  } catch {
    notify("Browser storage unavailable");
    return notes;
  }
}
function refreshNotes() {
  render(true);
  if (mode === "notesBtn") showNotes();
  refreshReview?.();
}
window.addEventListener("storage", (event) => {
  if (
    workspace &&
    (!event.key || event.key.startsWith("lumen:" + workspace + ":note:"))
  ) {
    notes = storedNotes();
    refreshNotes();
  }
});
function restoreNotes(earlier) {
  const body = modal("Restore earlier notes?", "note", "chat-text");
  const restore = button("Restore notes", () => {
    for (const note of earlier) {
      const key = noteKey(note);
      if (!read(key, null) && !write(key, note)) return;
    }
    write(workspace + ":restored", true);
    notes = storedNotes();
    refreshNotes();
    $("dialog").close();
  });
  restore.className = "action";
  body.append(
    element(
      "p",
      "These notes may belong to a different project. Check the export first. Existing notes at the same location will be kept.",
    ),
    dialogActions(
      button("Export earlier notes", () => downloadNotes(earlier)),
      restore,
    ),
  );
}
function updateNote(note, value) {
  const key = noteKey(note);
  const currentNote = read(key, null);
  if (JSON.stringify(currentNote) !== JSON.stringify(note.text ? note : null)) {
    const text =
      "Note changed in another tab. Copy your draft and reopen the note.";
    if ($("dialog").open) {
      const alert = $("body").querySelector("[role=alert]") || element("p", "");
      alert.setAttribute("role", "alert");
      alert.textContent = text;
      $("body").append(alert);
    } else notify(text);
    return false;
  }
  if (value) {
    if (!write(key, value)) return false;
    if (patchContexts.has(note))
      patchContexts.set(value, patchContexts.get(note));
  } else {
    try {
      localStorage.removeItem("lumen:" + key);
    } catch {
      notify("Browser storage unavailable");
      return false;
    }
  }
  notes = notes.filter((n) => noteKey(n) !== key);
  if (value) notes.push(value);
  refreshNotes();
  return true;
}
function editNote(note, context) {
  if (context) patchContexts.set(note, context);
  if (proposal?.note === note) return reviewFix(proposal);
  if (proposal?.batch?.includes(note))
    return notify("This note is in the active batch.");
  const body = modal(note.text ? "Edit note" : "Add note", "note", "chat-text");
  const location = element("div", "", "noteLocation");
  const path = element("span", note.path);
  path.title = note.path;
  location.append(
    fileIcon(note.path),
    path,
    element("b", "L" + lineLabel(note)),
  );
  const area = element("textarea", "");
  area.value = note.text;
  area.maxLength = 4000;
  area.placeholder = "What should change here?";
  area.setAttribute("aria-label", "Review note");
  function save(toggle = false) {
    if (!area.value.trim()) {
      area.focus();
      return;
    }
    const value = { ...note, text: area.value.trim() };
    if (toggle) value.resolved = !note.resolved;
    if (!updateNote(note, value)) return;
    $("dialog").close();
    return value;
  }
  const submit = button("Save note", () => save());
  submit.className = "action";
  submit.prepend(glyph("check", 16));
  const actions = dialogActions();
  body.append(location, area);
  if (note.text) {
    const remove = button("Delete note", () => {
      if (updateNote(note, null)) $("dialog").close();
    });
    remove.className = "removeNote";
    actions.append(
      remove,
      button(note.resolved ? "Reopen" : "Resolve", () => save(true)),
    );
  } else {
    const hint = element("kbd", shortcut("Ctrl Enter"));
    hint.setAttribute("aria-hidden", "true");
    actions.append(hint);
  }
  if (loaded && !note.resolved && noteChanged(note)) {
    const attach = button("Use current line", () => {
      const updated = {
        ...note,
        revision,
        text: area.value.trim() || note.text,
      };
      if (updateNote(note, updated)) editNote(updated);
    });
    body.append(
      attach,
      element(
        "p",
        "This file changed. Check line " +
          lineLabel(note) +
          " before reattaching this note.",
        "agentHint",
      ),
      element(
        "pre",
        lines[note.line - 1]?.slice(0, 512) ?? "Line no longer exists",
        "agentHint",
      ),
    );
    attach.disabled = (note.endLine || note.line) > lines.length;
  } else if (agent && !note.resolved) {
    const ask = button("Ask " + agent, async () => {
      if (proposal) return reviewFix(proposal);
      ask.disabled = true;
      try {
        await load("actions");
        if (!$("dialog").open || !ask.isConnected) return;
        const value = save();
        if (value) suggestFix(value);
      } catch {
        notify("Could not load agent tools");
      } finally {
        ask.disabled = false;
      }
    });
    const tip = element(
      "p",
      proposal
        ? "Finish the pending request before starting another."
        : note.patch
          ? "Preview the matching local lines before sending this note to " +
            agent +
            "."
          : note.endLine > note.line + 30
            ? "Only the first 31 selected lines fit the agent context. Select a shorter range to send it in full."
            : "Sends this note, file path and up to 61 lines to " +
              agent +
              ". Review before applying.",
      "agentHint",
    );
    ask.disabled = !!proposal;
    body.append(tip);
    actions.append(ask);
  }
  actions.append(submit);
  body.append(actions);
  area.onkeydown = (e) => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };
  area.focus();
}
function addNote() {
  if (!$("reviewHead").hidden)
    return notify("Select a line number in the diff to add a review note");
  if (!workspace || !lines.length) return notify("Open source first");
  const { line, endLine } = selectedSource || { line: current + 1 };
  showSelection(null);
  editNote(
    notes.find(
      (n) =>
        !n.patch &&
        n.path === file &&
        n.line === line &&
        (!endLine || (n.endLine || n.line) === endLine),
    ) || {
      path: file,
      line,
      ...(endLine > line ? { endLine } : {}),
      revision,
      text: "",
    },
  );
}
$("noteBtn").onclick = addNote;
function styles(name) {
  if ($(name + "Style")) return;
  const link = element("link", "");
  link.id = name + "Style";
  link.rel = "stylesheet";
  link.href = "/" + name + ".css";
  document.head.append(link);
}
async function showGit() {
  try {
    await load("review");
    if (mode === "gitBtn") {
      $("patchTools").hidden = false;
      await reviewChanges();
    }
  } catch {
    notify("Review unavailable");
  }
}
function copyLocation() {
  if (file)
    return copyText(
      file + ":" + (current + 1),
      "File and line",
      "Location copied",
    );
}
$("language").onclick = copyLocation;
const minimap = element("div", "", "minimap");
const canvas = document.createElement("canvas"),
  viewport = element("div", "", "extent");
minimap.append(canvas, viewport);
minimap.hidden = true;
$("primary").append(minimap);
let showMap = read("minimap", false),
  vim = read("vim", false);
function updateMap() {
  if (minimap.hidden) return;
  const total = viewer.scrollHeight || 1;
  const h = Math.min(
    minimap.clientHeight,
    Math.max(8, (minimap.clientHeight * viewer.clientHeight) / total),
  );
  viewport.style.height = h + "px";
  viewport.style.top =
    ((minimap.clientHeight - h) * viewer.scrollTop) /
      Math.max(1, total - viewer.clientHeight) +
    "px";
}
function drawMap() {
  minimap.hidden = !showMap || !lines.length || viewer.hidden || mobile.matches;
  $("primary").classList.toggle("mapped", !minimap.hidden);
  if (minimap.hidden) return;
  canvas.width = 64;
  canvas.height = Math.max(1, minimap.clientHeight);
  const ctx = canvas.getContext("2d");
  const items = visible || lines;
  const count = Math.min(canvas.height, items.length);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(
    "--muted",
  );
  for (let i = 0; i < count; i++) {
    const index = Math.floor((i * items.length) / count);
    const line = lines[visible ? visible[index] : index];
    const start = Math.min(60, line.slice(0, 64).search(/\S/));
    if (start >= 0)
      ctx.fillRect(
        start,
        Math.floor((i * canvas.height) / count),
        Math.min(64, line.length) - start,
        1,
      );
  }
  updateMap();
}
minimap.onpointerdown = (e) => {
  const row = Math.floor(
    ((e.clientY - minimap.getBoundingClientRect().top) / minimap.clientHeight) *
      (visible || lines).length,
  );
  jump(visible ? (visible[row] ?? current) : row);
};
function showChangedFiles() {
  revealPanel();
  side("gitBtn");
  results.querySelector("input[type=search]")?.focus();
}
const commandPanel = $("commands");
const commandQuery = $("commandQuery");
const commandList = $("commandList");
commandQuery.oninput = () => {
  const terms = commandQuery.value.toLowerCase().trim().split(/\s+/);
  for (const item of commandList.children) {
    const text = item.textContent.toLowerCase();
    item.hidden = !terms.every((term) => text.includes(term));
  }
  $("commandEmpty").hidden = !!commandList.querySelector(
    "button:not([hidden])",
  );
  commandList.scrollTop = 0;
};
function commands() {
  commandList.replaceChildren();
  commandQuery.value = "";
  $("commandEmpty").hidden = true;
  commandPanel.style.setProperty(
    "--anchor",
    $("menuBtn").getBoundingClientRect().left + "px",
  );
  const sourceActions = [
    ...(window.lspActions || []),
    ...(editable
      ? [
          ["Edit source", "Ctrl E", $("editBtn")],
          ["New file", "", $("newBtn")],
        ]
      : []),
    ...(!mobile.matches
      ? [
          [
            showMap ? "Hide minimap" : "Show minimap",
            "",
            () => {
              showMap = !showMap;
              write("minimap", showMap);
              drawMap();
            },
            "columns",
          ],
        ]
      : []),
    [
      vim ? "Disable Vim navigation" : "Enable Vim navigation (j k g G / n N)",
      "",
      () => {
        vim = !vim;
        write("vim", vim);
        notify(vim ? "Vim navigation on" : "Vim navigation off");
      },
    ],
    ["Wrap long lines", "", $("wrapBtn")],
    ["Share source", "", $("shareBtn")],
    ["Find in file", "Ctrl F", $("findBtn")],
    ["Go to line", "Ctrl G", go, "hash"],
    [
      "Jump to symbol",
      "Ctrl Shift O",
      () => {
        if (narrow.matches) panels("outline");
        else {
          document.body.classList.remove("noOutline");
          syncPanels();
        }
        $("symbolFilter").select();
      },
      "tree-view",
    ],
    ["Fold current block", "Alt F", fold, "caret-double-up"],
    ["Copy file and line", "", copyLocation, "file-text"],
    ["Add line note", "Alt N", addNote, "note-pencil"],
    ...(notes.some((n) => !n.patch && n.path === file && !n.resolved)
      ? [
          ["Next open note", "F8", () => nextNote(false), "arrow-down"],
          ["Previous open note", "Shift F8", () => nextNote(true), "arrow-up"],
        ]
      : []),
    ...(tabs.length > 1
      ? [
          ["Previous tab", "Alt [", () => switchTab(-1), "caret-left"],
          ["Next tab", "Alt ]", () => switchTab(1), "caret-right"],
        ]
      : []),
    ["Close tab", "Alt W", () => closeTab(file), "x"],
    ...(!mobile.matches
      ? [
          [
            $("pin").hidden ? "Split snapshot" : "Close split",
            "",
            $("splitBtn"),
          ],
        ]
      : []),
    [
      watching ? "Pause automatic reload" : "Resume automatic reload",
      "",
      () => {
        watching = !watching;
      },
      "arrows-clockwise",
    ],
    ["Zoom in", "Ctrl +", () => zoom(height - 8), "magnifying-glass"],
    ["Zoom out", "Ctrl -", () => zoom(height - 10), "magnifying-glass"],
  ];
  const reviewActions = [
    [
      "Review details",
      "",
      document.querySelector(".changeTitle"),
      "git-pull-request",
    ],
    ["Changed files", "Ctrl Shift O", showChangedFiles, "file-code"],
    ["Review notes", "", $("outlineBtn"), "chat-text"],
    ["Close review", "", document.querySelector(".closeReview"), "x"],
  ];
  for (const [label, key, action, icon] of [
    ...($("reviewHead").hidden ? [] : reviewActions),
    ...(project
      ? [["Back to projects", "", () => location.assign("/"), "folder-open"]]
      : []),
    ["Quick open", "Ctrl P", $("quick")],
    ["Toggle sidebar", "Ctrl B", $("filesBtn"), "sidebar-simple"],
    ...($("back").disabled ? [] : [["Go back", "Alt ←", $("back")]]),
    ...($("forward").disabled ? [] : [["Go forward", "Alt →", $("forward")]]),
    [
      "Search workspace",
      "Ctrl Shift F",
      () => {
        revealPanel();
        side("workspaceSearch");
      },
      "magnifying-glass",
    ],
    ...($("reviewHead").hidden && file ? sourceActions : []),
    ...(agent
      ? [["Batch fixes", "Ctrl Shift Enter", batchNotes, "chat-text"]]
      : []),
    ["Refresh workspace", "", $("refresh")],
  ]) {
    if (!action) continue;
    const b = button(label, () => {
      commandPanel.hidePopover();
      if (typeof action === "function") action();
      else action.click();
    });
    const kind = action.dataset?.icon;
    b.prepend(glyph(icon || icons[kind] || kind || "command", 17));
    if (key) b.append(element("kbd", shortcut(key)));
    commandList.append(b);
  }
}
commandPanel.addEventListener("beforetoggle", (e) => {
  if (e.newState === "open") {
    commandQuery.autofocus = matchMedia("(pointer: fine)").matches;
    panels();
    commands();
    commandList.scrollTop = 0;
  }
});
commandPanel.onkeydown = (e) => {
  if (e.isComposing || e.target === $("themeSelect")) return;
  if (e.target === commandQuery) {
    if (e.key === "Enter") {
      e.preventDefault();
      commandList.querySelector("button:not([hidden]):enabled")?.click();
      return;
    }
    if (["Home", "End"].includes(e.key)) return;
  } else if (
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    (e.key === "Backspace" || (e.key.length === 1 && e.key !== " "))
  ) {
    commandQuery.focus();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const items = Array.from(
    commandList.querySelectorAll("button:not([hidden]):enabled"),
  );
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  const target =
    e.key === "Home"
      ? 0
      : e.key === "End" || (i === -1 && e.key === "ArrowUp")
        ? items.length - 1
        : (i + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
  items[target].focus();
};
function switchTab(delta) {
  if (tabs.length < 2) return;
  const path = tabs[(tabs.indexOf(file) + delta + tabs.length) % tabs.length];
  openFile(path, positions.get(path) || 1, true);
}
window.onkeydown = (e) => {
  if (
    e.isComposing ||
    $("fixView") ||
    e.defaultPrevented ||
    e.getModifierState("AltGraph") ||
    $("dialog").open ||
    $("editor").open
  )
    return;
  if (commandPanel.matches(":popover-open")) {
    if (["Escape", "Control", "Alt", "Meta", "Shift"].includes(e.key)) return;
    if (
      (e.metaKey || e.ctrlKey) &&
      (e.key.toLowerCase() === "k" ||
        (e.shiftKey && e.key.toLowerCase() === "p"))
    ) {
      e.preventDefault();
      commandPanel.hidePopover();
      $("menuBtn").focus();
      return;
    }
    if (e.target === commandQuery || (!e.metaKey && !e.ctrlKey && !e.altKey))
      return;
    commandPanel.hidePopover();
  }
  if (e.key === "Escape") {
    if (selectedSource) return dismissSelection.click();
    if ($("quick").getAttribute("aria-expanded") === "true")
      return $("quick").click();
    panels();
    if (filter.value) {
      filter.value = "";
      tree();
    }
    $("close").click();
    return;
  }
  const key = e.key.toLowerCase();
  const k =
    (e.altKey || !/^[a-z]$/.test(key)) && /^Key[A-Z]$/.test(e.code)
      ? e.code.slice(-1).toLowerCase()
      : key;
  if (
    vim &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !viewer.hidden &&
    !e.target.matches("input,textarea,select")
  ) {
    const motion = {
      j: () => jump(current + 1),
      k: () => jump(current - 1),
      g: () => jump(0),
      G: () => jump(lines.length - 1),
      "/": () => $("findBtn").click(),
      n: () => moveMatch(1),
      N: () => moveMatch(-1),
    };
    if (Object.hasOwn(motion, e.key)) {
      e.preventDefault();
      motion[e.key]();
      return;
    }
  }
  if (
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    (key === "arrowleft" || key === "arrowright") &&
    !e.target.matches("input, textarea, select, [contenteditable]")
  ) {
    e.preventDefault();
    if (!e.repeat) $(key === "arrowleft" ? "back" : "forward").click();
    return;
  }
  const inReview = !$("reviewHead").hidden;
  if (
    !inReview &&
    e.key === "F8" &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.target.matches("input,textarea,select")
  ) {
    e.preventDefault();
    nextNote(e.shiftKey);
    return;
  }
  if (e.altKey && (inReview || e.target.matches("input, textarea, select")))
    return;
  if (agent && (e.metaKey || e.ctrlKey) && e.shiftKey && k === "enter") {
    e.preventDefault();
    batchNotes();
    return;
  }
  if (
    e.altKey &&
    ["w", "n", "f", "[", "]", ...(agent ? ["e"] : [])].includes(k)
  ) {
    e.preventDefault();
    if (k === "w") closeTab(file);
    else if (k === "n" || k === "e") addNote();
    else if (k === "f") fold();
    else switchTab(k === "]" ? 1 : -1);
    return;
  }
  if (!e.metaKey && !e.ctrlKey) return;
  const actions = {
    ...(editable ? { e: $("editBtn") } : {}),
    p: e.shiftKey ? $("menuBtn") : $("quick"),
    b: $("filesBtn"),
    f: $("findBtn"),
    g: $("gotoBtn"),
    k: $("menuBtn"),
  };
  if (e.shiftKey && k === "f") {
    e.preventDefault();
    revealPanel();
    side("workspaceSearch");
  } else if (e.shiftKey && k === "o") {
    e.preventDefault();
    if (inReview) return showChangedFiles();
    if (narrow.matches) panels("outline");
    else {
      document.body.classList.remove("noOutline");
      syncPanels();
    }
    $("symbolFilter").select();
  } else if (inReview && !["p", "b", "k"].includes(k)) {
    return;
  } else if (["+", "=", "-", "0"].includes(k)) {
    e.preventDefault();
    zoom(k === "0" ? 14 : height - (k === "-" ? 10 : 8));
  } else if (Object.hasOwn(actions, k)) {
    e.preventDefault();
    actions[k].click();
    if (actions[k] === $("menuBtn")) commandQuery.focus();
  }
};
async function readText(response, line, signal) {
  if (Number(response.headers.get("content-length")) < 524288 || !response.body)
    return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let shown = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value, { stream: true }));
    if (signal.aborted) return "";
    if (shown || chunks.length > 4) continue;
    const preview = chunks.join("").slice(0, 131072).split(/\r?\n/, 4096);
    preview.pop(); // Last line may be incomplete.
    if (preview.length < line + Math.ceil(viewer.clientHeight / height))
      continue;
    shown = true;
    lines = preview;
    message("");
    resetLayout();
    jump(line - 1);
  }
  chunks.push(decoder.decode());
  return chunks.join("");
}
async function openFile(
  path,
  line = 1,
  push = false,
  restore = null,
  fallback = [],
) {
  if (!path) return;
  clearTimeout(lineTimer);
  if (file && loaded) positions.set(file, current + 1);
  const image = imagePath(path);
  line = Math.max(1, Math.min(1000000, line));
  request?.abort();
  const controller = (request = new AbortController());
  const boot = $("initial");
  const data = boot && JSON.parse(boot.textContent);
  boot?.remove();
  const cached = data?.path === path ? data : null;
  visitFile(path, line, push);
  file = path;
  revision = "";
  loaded = false;
  current = 0;
  visible = null;
  ranges = null;
  folded.clear();
  if (!tabs.includes(file)) tabs.push(file);
  if (tabs.length > 24) tabs.shift();
  recent = [path, ...recent.filter((p) => p !== path)].slice(0, 6);
  saveTabs();
  lines = [];
  sourceView();
  $("total").textContent = "";
  $("symbolFilter").value = "";
  $("language").textContent = base(file).split(".").pop().toUpperCase();
  tabBar();
  panels();
  filter.value = "";
  $("quick").setAttribute("aria-expanded", false);
  $("path").title = path;
  $("path").replaceChildren();
  let prefix = "";
  for (const part of path.split("/").slice(0, -1)) {
    prefix += part + "/";
    const dir = prefix;
    const crumb = button(part, () => {
      revealPanel();
      filter.value = dir;
      side("browse");
      filter.focus();
    });
    crumb.title = "Find files under " + dir;
    $("path").append(crumb, element("span", "/"));
  }
  $("path").append(element("b", base(path)));
  document.title = path + " · Lumen";
  matches = [];
  resetLayout();
  if (!boot) viewer.scrollTo(0, 0);
  $("state").textContent = "";
  $("symbols").replaceChildren();
  $("bar").hidden = true;
  find.value = $("count").textContent = "";
  message("");
  const finish = busy();
  if (!boot) render(true);
  if (paths.length && mode === "browse") {
    if (boot)
      requestAnimationFrame(() => {
        if (request === controller) tree();
      });
    else tree();
  }
  try {
    if (image) {
      message("");
      return preview();
    }
    if (cached?.partial) {
      const first = cached.text.split(/\r?\n/, 4097);
      first.pop();
      if (first.length >= line + Math.ceil(viewer.clientHeight / height)) {
        lines = first;
        message("");
        remap();
        jump(line - 1);
        // Give the preview a paint opportunity before transferring a large
        // file. Background tabs can stop animation frames during navigation.
        if (!document.hidden) {
          await new Promise((resolve) => {
            const fallback = setTimeout(resolve, 80);
            requestAnimationFrame(() => {
              clearTimeout(fallback);
              setTimeout(resolve, 0);
            });
          });
        }
        if (controller.signal.aborted) return;
      }
    }
    const response =
      cached && !cached.partial
        ? null
        : await localAPI("/api/file?path=" + encodeURIComponent(path), {
            signal: controller.signal,
          });
    if (controller.signal.aborted) return;
    revision = response ? response.headers.get("X-Revision") : cached.revision;

    if (response && !response.ok) {
      lines = [];
      remap();
      render(true);
      if (
        fallback.length &&
        (response.status === 415 || response.status === 413)
      ) {
        tabs = tabs.filter((p) => p !== path);
        recent = recent.filter((p) => p !== path);
        return openFile(fallback[0], 1, false, null, fallback.slice(1));
      }
      if (response.status === 415)
        return message("Only UTF-8 text files can be displayed");
      if (response.status === 413) return message("File exceeds 16 MiB");
      if (response.status === 404)
        return message("File unavailable or over 16 MiB");
      throw Error();
    }
    const text = !response
      ? cached.text
      : lines.length
        ? await response.text()
        : await readText(response, line, controller.signal);
    if (controller.signal.aborted) return;
    const selected = lines.length ? current : line - 1;
    // A million 23px rows fit within Chromium's scroll height limit.
    lines = text.split(text.includes("\r") ? /\r?\n/ : "\n", 1_000_002);
    if (lines.at(-1) === "") lines.pop();
    if (lines.length > 1_000_000) {
      lines = [];
      render(true);
      return message("File exceeds the 1,000,000 line display limit");
    }
    message(lines.length ? "" : "Empty file");
    resetLayout();
    jump(selected);
    loaded = true;
    if (mode === "notesBtn") showNotes();
    if (notes.some(noteChanged)) notify("File changed · check note locations");
    drawMap();
    if (restore !== null) {
      viewer.scrollTop = restore.top;
      render();
      viewer.scrollLeft = restore.left;
    }
    if (find.value) search();
    requestAnimationFrame(() => {
      setTimeout(() => {
        if (!controller.signal.aborted)
          outline(controller).catch(() => notify("Outline unavailable"));
      }, 0);
    });
  } catch {
    if (!controller.signal.aborted) {
      lines = [];
      render(true);
      $("state").textContent = "";
      message("Unable to read this file");
    }
  } finally {
    finish();
  }
}
function locationFile() {
  saveViewport();
  visit = visits.findIndex((entry) => entry.id === history.state);
  updateNavigation();
  const q = new URLSearchParams(location.search);
  if (q.get("path"))
    openFile(
      q.get("path"),
      parseInt(q.get("line"), 10) || 1,
      false,
      visits[visit]?.scroll,
    );
  else if (file) closeTab(file);
}
window.onpopstate = locationFile;
async function readPatch() {
  const response = await localAPI("/api/pull");
  if (!response.ok) throw Error("Review unavailable");
  return response.text();
}
async function readReviewDetails() {
  try {
    const response = await localAPI("/api/review-title");
    if (response.ok)
      return {
        title: await response.text(),
        sha: response.headers.get("X-Review-Head"),
      };
  } catch {
    // A missing title must not prevent reviewing the patch.
  }
  return null;
}
async function openDefaultFile() {
  if (recent[0]) return openFile(recent[0], positions.get(recent[0]) || 1);
  if (!paths.length) return message("No visible files in this workspace");
  // Only probe a bounded set on a fresh visit. Explicit choices still show errors.
  const preferred = [
    "main.blood",
    "main.go",
    "src/main.blood",
    "README.md",
  ].find((p) => paths.includes(p));
  const path = preferred || paths[0];
  const fallback = paths.slice(0, 8).filter((p) => p !== path);
  return openFile(path, 1, false, null, fallback);
}
async function index() {
  const finish = busy();
  try {
    const response = await localAPI("/api/files");
    if (response.status === 401)
      return message("Open the private link from the Lumen terminal.");
    if (!response.ok) throw Error();
    const incoming = response.headers.get("X-Workspace");
    if (workspace && workspace !== incoming) {
      if ($("editor").open)
        return notify("Workspace changed. Copy your draft before refreshing.");
      return location.reload();
    }
    const firstVisit = !workspace && !file;
    workspace = incoming;
    if (response.headers.get("X-LSP") === "true")
      load("lsp").catch(() => notify("Language tools unavailable"));
    publicReview = response.headers.get("X-Public-Review") === "true";
    pullURL = response.headers.get("X-Pull") || "";
    $("pullBtn").hidden = !pullURL;
    $("pullBtn").textContent = pullURL.startsWith("https://gitlab.com/")
      ? "Review merge request"
      : "Review pull request";
    editable = response.headers.get("X-Edit") === "true";
    const provider = response.headers.get("X-Agent");
    agent = !editable
      ? ""
      : provider === "codex"
        ? "Codex"
        : provider === "claude"
          ? "Claude"
          : provider === "custom"
            ? "Custom"
            : "";
    $("editBtn").hidden = !editable;
    $("newBtn").hidden = !editable || mode !== "browse";
    $("access").firstChild.replaceWith(
      glyph(editable ? "lock-simple-open" : "lock-simple", 15),
    );
    $("readonly").textContent = editable ? "Editing enabled" : "Read only";
    gitEnabled = response.headers.get("X-Git") === "true";
    const files = await response.json();
    if (file && !paths.length && !document.hidden) {
      await new Promise((resolve) =>
        requestAnimationFrame(() => setTimeout(resolve, 0)),
      );
    }
    paths = files.sort();
    const truncated = response.headers.get("X-Index-Limit") === "true";
    $("fileCount").textContent =
      formatCount(paths.length) + (truncated ? "+" : "") + " files";
    if (truncated)
      notify("Some files were omitted at the index, path or depth limit");
    notes = storedNotes();
    const session = read(workspace + ":session", {});
    const available = new Set(paths);
    tabs = [
      ...new Set([
        ...(session.tabs || []).filter((p) => available.has(p)),
        ...tabs,
      ]),
    ].slice(-24);
    recent = [
      ...new Set([
        ...recent,
        ...(session.recent || []).filter((p) => available.has(p)),
      ]),
    ].slice(0, 6);
    positions = new Map([...(session.positions || []), ...positions]);
    if (
      firstVisit &&
      project &&
      launchParams.has("review") &&
      mode === "browse"
    ) {
      try {
        await load("review");
        if (
          !file &&
          mode === "browse" &&
          (await openReviewURL(launchParams.get("review")))
        )
          return;
      } catch (error) {
        notify(error.message);
      }
    }
    if (firstVisit && pullURL && mode === "browse") {
      styles("diff");
      try {
        await Promise.all([load("review"), load("diff")]);
        if (!file && mode === "browse") {
          await side("gitBtn", true);
          await openInitialReview();
          if (!$("reviewHead").hidden) return;
        }
      } catch {
        notify("Review unavailable. Open Review to retry.");
      }
    }
    if (!file && paths.length) {
      await openDefaultFile();
    } else if (file) {
      tree();
      if (tabs.length > 1) tabBar();
      saveTabs();
      if (notes.length) render(true);
    } else message("No visible files in this workspace");
    if (mode === "workspaceSearch" || mode === "notesBtn") side(mode);
  } catch {
    $("tree").textContent = "File list unavailable";
    if (!file)
      message(
        project
          ? "Project unavailable. Choose another folder from Projects."
          : "Unable to open workspace",
      );
  } finally {
    finish();
  }
}
$("refresh").onclick = () => {
  index();
  if (file) openFile(file, current + 1, false, readerScroll());
  if (mode === "gitBtn") showGit();
};
let checking = false;
async function checkFile() {
  if (
    !watching ||
    $("fixView") ||
    !loaded ||
    !revision ||
    document.hidden ||
    checking ||
    viewer.hidden ||
    $("dialog").open ||
    $("editor").open
  )
    return;
  const active = request;
  checking = true;
  try {
    const response = await localAPI("/api/stamp?path=" + encode(file));
    const stamp = await response.text();
    if (active !== request || $("editor").open) return;
    if (!response.ok) {
      notify("Source unavailable · showing last version");
      return;
    }
    if (stamp !== revision) {
      notify("Source changed · reloading");
      openFile(file, current + 1, false, readerScroll());
    }
  } catch {
    notify("Server unavailable");
  } finally {
    checking = false;
  }
}
window.addEventListener("focus", checkFile);
setInterval(checkFile, 3500);
window.addEventListener("pagehide", saveTabs);
locationFile();
index();
if (read("size", 14) !== 14) zoom(read("size", 14));
for (const id of ["editBtn", "newBtn", "shareBtn"]) {
  $(id).onclick = async () => {
    try {
      if (!$("reviewHead").hidden && id !== "newBtn")
        return notify("Close the review to work with the source file");
      const active = request,
        selection = selectedSource;
      await load("actions");
      if (id === "shareBtn") {
        if (active !== request || selection !== selectedSource)
          return notify("Source or selection changed. Review and share again.");
        shareSource();
      } else await editSource(id === "newBtn");
    } catch {
      notify("Unable to open this action. Refresh and try again.");
    }
  };
}
