"use strict";
const byId = (id) => document.getElementById(id);
const field = byId("projectPath");
const key = "lumen:projects:" + document.body.dataset.root;
const statusLine = byId("status");
let recent = [],
  options = [],
  choice = -1,
  currentRequest;
try {
  const theme = JSON.parse(localStorage.getItem("lumen:theme"));
  document.documentElement.classList.toggle(
    "light",
    theme === "light" ||
      (theme === "system" &&
        matchMedia("(prefers-color-scheme: light)").matches),
  );
  const saved = JSON.parse(localStorage.getItem(key));
  if (Array.isArray(saved))
    recent = saved.filter((item) => typeof item?.path === "string");
} catch {
  statusLine.textContent = "Project history is unavailable in this browser.";
}
function save() {
  recent = recent
    .filter((item) => item.pin)
    .concat(recent.filter((item) => !item.pin).slice(0, 50));
  try {
    localStorage.setItem(key, JSON.stringify(recent));
  } catch {
    statusLine.textContent = "Project history is unavailable in this browser.";
  }
}
function remember(path) {
  const old = recent.find((item) => item.path === path);
  recent = [old || { path }, ...recent.filter((item) => item.path !== path)];
  save();
}
function icon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  svg.setAttribute("width", 18);
  svg.setAttribute("height", 18);
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#lu-" + id);
  svg.append(use);
  return svg;
}
function go(path) {
  const params = new URLSearchParams({ project: "." });
  if (path.startsWith("https://")) params.set("review", path);
  else params.set("project", path);
  return "/?" + params;
}
function action(label, id, handle) {
  const button = document.createElement("button");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(id));
  button.onclick = handle;
  return button;
}
function row(path, label) {
  const line = document.createElement("div");
  line.className = "row";
  const a = document.createElement("a");
  a.href = go(path);
  a.title = path;
  a.onclick = () => remember(path);
  const name = document.createElement("span");
  name.textContent = label;
  a.append(
    icon(path.startsWith("https://") ? "git-pull-request" : "folder"),
    name,
  );
  line.append(a);
  return line;
}
function historyList() {
  byId("saved").hidden = !recent.length;
  byId("recent").replaceChildren(
    ...recent.map((item) => {
      const path = item.path;
      const line = row(path, path === "." ? "Current folder" : path);
      const pin = action(
        (item.pin ? "Unpin " : "Pin ") + path,
        "push-pin",
        () => {
          item.pin = !item.pin;
          save();
          historyList();
        },
      );
      pin.setAttribute("aria-pressed", !!item.pin);
      line.append(
        pin,
        action("Forget " + path, "x", () => {
          recent = recent.filter((r) => r !== item);
          save();
          historyList();
        }),
      );
      return line;
    }),
  );
}
function browse(path) {
  field.value = path ? path + "/" : "";
  field.focus();
  list();
}
function projectHeaders(path) {
  return path && path !== "."
    ? { "X-Lumen-Project": "path=" + encodeURIComponent(path) }
    : {};
}
function select(i) {
  options[choice]?.classList.remove("chosen");
  choice = i;
  options[i]?.classList.add("chosen");
  options[i]?.scrollIntoView({ block: "nearest" });
}
async function list() {
  const raw = field.value.replace(/^\.\//, "");
  currentRequest?.abort();
  const controller = (currentRequest = new AbortController());
  options = [];
  choice = -1;
  statusLine.textContent = "";
  const folders = byId("folders");
  folders.replaceChildren();
  byId("saved").hidden = !!raw || !recent.length;
  byId("location").textContent = "";
  if (/^https?:/i.test(raw)) return;
  const start = raw.lastIndexOf("/") + 1;
  const prefix = raw.slice(0, start);
  const query = raw.slice(start).toLowerCase();
  const parent = prefix.slice(0, -1);
  try {
    const response = await fetch("/api/projects", {
      headers: projectHeaders(parent),
      signal: controller.signal,
    });
    if (!response.ok) throw Error();
    const projects = await response.json();
    if (controller.signal.aborted) return;
    byId("location").textContent = prefix || "Folders";
    if (parent) {
      const up = action("Parent folder", "arrow-left", () =>
        browse(parent.split("/").slice(0, -1).join("/")),
      );
      up.append("Parent folder");
      folders.append(up);
    }
    const matches = projects
      .filter(({ name }) => name.toLowerCase().includes(query))
      .sort(
        ({ name: a }, { name: b }) =>
          Number(b.toLowerCase().startsWith(query)) -
            Number(a.toLowerCase().startsWith(query)) || a.localeCompare(b),
      );
    const chunk = () => {
      for (const { name, git } of matches.slice(
        options.length,
        options.length + 100,
      )) {
        const path = prefix + name;
        const line = row(path, name);
        if (git) {
          const tag = document.createElement("small");
          tag.textContent = "Git";
          line.append(tag);
        }
        line.append(
          action("Browse " + name, "caret-right", () => browse(path)),
        );
        options.push(line);
        folders.append(line);
      }
      if (options.length < matches.length) {
        const more = document.createElement("button");
        more.textContent = "More folders";
        more.onclick = () => {
          more.remove();
          chunk();
        };
        folders.append(more);
      }
    };
    chunk();
    if (!matches.length)
      byId("location").textContent = query
        ? "No matching folders"
        : "No subfolders";
    if (query && options.length) select(0);
  } catch {
    if (!controller.signal.aborted)
      statusLine.textContent = "Choose a folder inside the launch directory.";
  }
}
byId("current").onclick = () => remember(".");
field.oninput = list;
field.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    browse("");
    return;
  }
  if (e.key === "Tab" && !e.shiftKey && choice >= 0) {
    e.preventDefault();
    browse(options[choice].firstChild.title);
  } else if (["ArrowUp", "ArrowDown"].includes(e.key) && options.length) {
    e.preventDefault();
    select(
      ((choice < 0 && e.key === "ArrowUp" ? 0 : choice) +
        (e.key === "ArrowDown" ? 1 : -1) +
        options.length) %
        options.length,
    );
  }
};
window.onkeydown = (e) => {
  if (
    e.key === "/" &&
    e.target !== field &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey
  ) {
    e.preventDefault();
    field.focus();
  }
};
byId("launch").onsubmit = async (e) => {
  e.preventDefault();
  const path =
    options[choice]?.firstChild.title ||
    field.value.replace(/^\.\//, "").replace(/\/$/, "") ||
    ".";
  try {
    const review = path.startsWith("https://");
    const response = await fetch(
      review
        ? "/api/review-url?url=" + encodeURIComponent(path)
        : "/api/projects",
      { headers: review ? {} : projectHeaders(path) },
    );
    if (!response.ok) throw Error();
    remember(path);
    location.assign(go(path));
  } catch {
    statusLine.textContent =
      "Use an available folder or a supported public review link.";
  }
};
historyList();
list();
