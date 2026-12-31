"use strict";
(() => {
  const commands = [
    ["Go to definition", "F12", "definition"],
    ["Find references", "Shift F12", "references"],
    ["Symbol documentation", "Ctrl I", "hover"],
    ["Incoming calls", "Alt Shift H", "incomingCalls"],
    ["Outgoing calls", "", "outgoingCalls"],
    ["File diagnostics", "", "diagnostics"],
  ];
  const names = Object.fromEntries(
    commands.map(([label, , op]) => [op, label]),
  );
  let pinned, timer, hover, panel, running;
  const source = () =>
    file && revision && loaded && $("reviewHead").hidden && !viewer.hidden;

  // DOM text offsets and LSP positions are both UTF-16 code units.
  function position(node, offset) {
    const code = node?.parentElement?.closest("#rows code");
    if (!code) return;
    const range = document.createRange();
    range.selectNodeContents(code);
    range.setEnd(node, offset);
    return {
      line: Number(code.parentElement.dataset.index),
      character: range.toString().length,
    };
  }
  function cursor() {
    const selection = getSelection();
    const point = position(selection.anchorNode, selection.anchorOffset);
    if (point) return point;
    if (pinned?.request === request) return pinned;
    const line = (lines[current] || "").slice(0, 4096);
    const name =
      line.match(/[\p{L}_$][\p{L}\p{N}_$]*(?=\s*\()/u) ||
      line.match(/[\p{L}_$]/u);
    return { line: current, character: name?.index || 0 };
  }
  function mouse(e) {
    if (!e.target.closest("#rows code")) return;
    const p = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (p) return position(p.offsetNode, p.offset);
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r) return position(r.startContainer, r.startOffset);
  }
  rows.addEventListener("click", (e) => {
    const point = mouse(e);
    if (!point) {
      pinned = null;
      return;
    }
    pinned = { ...point, request };
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      ask("definition", point);
    }
  });
  function cancelHover() {
    clearTimeout(timer);
    panel?.remove();
    hover = null;
  }
  rows.addEventListener("pointermove", (e) => {
    cancelHover();
    if (
      !source() ||
      e.pointerType !== "mouse" ||
      e.buttons ||
      running ||
      !e.target.closest("code")
    )
      return;
    timer = setTimeout(() => {
      const point = mouse(e);
      if (
        !point ||
        !/[\p{L}\p{N}_$]/u.test(lines[point.line]?.[point.character] || "")
      )
        return;
      hover = e;
      ask("hover", point, e);
    }, 600);
  });
  rows.addEventListener("pointerleave", cancelHover);
  viewer.addEventListener("scroll", cancelHover, { passive: true });
  window.addEventListener(
    "keydown",
    (e) => {
      cancelHover();
      if (
        !source() ||
        e.isComposing ||
        e.defaultPrevented ||
        $("dialog").open ||
        $("editor").open ||
        e.target.closest("input,textarea,[contenteditable]")
      )
        return;
      const k = e.key.toLowerCase();
      const op =
        k === "f12"
          ? e.shiftKey
            ? "references"
            : "definition"
          : e.altKey && k === "u"
            ? "references"
            : e.altKey && e.shiftKey && k === "h"
              ? "incomingCalls"
              : (e.ctrlKey || e.metaKey) && k === "i"
                ? "hover"
                : "";
      if (op) {
        e.preventDefault();
        ask(op, cursor());
      }
    },
    true,
  );
  window.lspActions = commands.map(([label, key, op]) => [
    label,
    key,
    () => ask(op, cursor()),
  ]);

  async function query(op, point) {
    let body = {
      path: file,
      revision,
      line: point.line,
      character: point.character,
      op,
    };
    const headers = {
      "X-Lumen": "1",
      "X-Workspace": workspace,
      "Content-Type": "application/json",
    };
    const signal = AbortSignal.timeout(62000);
    let delay = 65;
    for (;;) {
      const response = await localAPI("/api/lsp", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok)
        throw Error(
          response.status === 409
            ? "Source changed. Reload and try again."
            : (await response.text()) || "Language server unavailable",
        );
      const data = await response.json();
      if (response.status !== 202) return data;
      body = data;
      await new Promise((done) => setTimeout(done, delay));
      delay = Math.min(delay + 25, 400);
    }
  }
  function tip(text, event) {
    panel = element("pre", text);
    panel.style.cssText =
      "position:fixed;z-index:30;max-width:min(520px,90vw);max-height:220px;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:12px 14px;background:var(--soft);border:1px solid var(--edge);border-radius:8px;font:13px/1.45 var(--mono);pointer-events:none";
    document.body.append(panel);
    panel.style.left =
      Math.min(event.clientX + 10, innerWidth - panel.offsetWidth - 8) + "px";
    panel.style.top =
      (event.clientY + panel.offsetHeight + 24 < innerHeight
        ? event.clientY + 18
        : event.clientY - panel.offsetHeight - 10) + "px";
  }
  function locationOf(item, base, available) {
    if (!item) return;
    const loc = item.from || item.to || item;
    const uri = loc.targetUri || loc.uri;
    const start = (loc.targetSelectionRange || loc.selectionRange || loc.range)
      ?.start;
    if (!start || !Number.isSafeInteger(start.line) || start.line < 0) return;
    if (!uri) return { ...start, path: file };
    try {
      const targetURL = new URL(uri);
      if (targetURL.protocol !== "file:" || targetURL.hostname) return;
      const target = decodeURIComponent(targetURL.pathname);
      const prefix = decodeURIComponent(new URL(base).pathname);
      const path = target.slice(prefix.length);
      if (target.startsWith(prefix) && available.has(path))
        return { ...start, path };
    } catch {}
  }
  function goTo(target) {
    if ($("dialog").open) $("dialog").close();
    openFile(target.path, target.line + 1, true);
    pinned = { ...target, request };
  }
  function show(op, data, event) {
    if (data.published) {
      const marks = new Map();
      for (const item of data.diagnostics || []) {
        const line = item.range?.start?.line;
        if (!marks.has(line)) marks.set(line, item);
      }
      const origin = request;
      window.lspMark = (line, number) => {
        if (request !== origin) return;
        if (number.dataset.originalTitle !== undefined) {
          number.title = number.dataset.originalTitle;
          number.style.boxShadow = "";
        }
        if (!marks.has(line)) return;
        number.dataset.originalTitle = number.title;
        const item = marks.get(line);
        number.style.boxShadow =
          "inset 3px 0 var(" +
          (item.severity === 1 ? "--red" : "--accent") +
          ")";
        number.title = [number.title, item.message].filter(Boolean).join("\n");
      };
      for (const row of rows.children)
        window.lspMark(+row.dataset.index, row.firstChild);
    }
    if (op === "hover") {
      const text = [data.result?.contents]
        .flat()
        .map((v) => (typeof v === "string" ? v : v?.value))
        .filter(Boolean)
        .join("\n\n");
      if (event) {
        if (text) tip(text, event);
        return;
      }
      if (text) modal(names[op]).append(element("pre", text));
      else notify("No documentation found");
      return;
    }
    const output = op === "diagnostics" ? data.diagnostics : data.result;
    const links = [];
    const available = new Set(paths);
    for (const item of [output].flat()) {
      const target = locationOf(item, data.root, available);
      if (!target) continue;
      links.push({
        target,
        description: item.message || item.from?.name || item.to?.name || "",
      });
    }
    if (!links.length)
      return notify(
        op === "diagnostics"
          ? data.published
            ? "No diagnostics"
            : "No diagnostics reported yet"
          : "No results in this workspace",
      );
    if (op === "definition" && links.length === 1) return goTo(links[0].target);
    const body = modal(names[op] + " · " + links.length);
    let index = 0;
    function more() {
      const end = Math.min(index + 60, links.length);
      while (index < end) {
        const { target, description } = links[index++];
        const b = button(
          target.path +
            ":" +
            (target.line + 1) +
            (description ? " · " + description : ""),
          () => goTo(target),
        );
        b.style.cssText =
          "display:block;width:100%;text-align:left;white-space:normal;overflow-wrap:anywhere";
        body.append(b);
      }
      if (index < links.length) {
        const b = button("More results", () => {
          b.remove();
          more();
        });
        body.append(b);
      }
    }
    more();
  }
  async function ask(op, point, event) {
    if (!source()) return;
    const issued = request;
    if (!event) cancelHover();
    if (running) await running.catch(() => {});
    if (issued !== request || running || (event && hover !== event)) return;
    const finish = event ? () => {} : busy();
    const progress = setTimeout(() => {
      if (!event && issued === request)
        notify("Still waiting for the language server");
    }, 4000);
    try {
      const data = await (running = query(op, point));
      if (
        issued !== request ||
        (event && hover !== event) ||
        !source() ||
        $("dialog").open ||
        $("editor").open
      )
        return;
      show(op, data, event);
    } catch (e) {
      if (!event && issued === request) notify(e.message);
    } finally {
      clearTimeout(progress);
      running = null;
      finish();
    }
  }
})();
