"use strict";
function snapshot(path, first, block) {
  const last = first + block.length - 1;
  const list = element("ol", "");
  list.start = first;
  for (let n = first; n <= last; n++) {
    const item = element("li", block[n - first]);
    item.id = "L" + n;
    if (n === current + 1) item.className = "active";
    list.append(item);
  }
  const header = element(
    "header",
    base(path) + " · Lines " + first + "–" + last,
  );
  const title = element("title", base(path) + " · Lumen");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  ${title.outerHTML}<style>:root{color-scheme:light dark}body{margin:0;font:14px/1.65 monospace}header{padding:16px;font:600 16px system-ui;overflow-wrap:anywhere;border-bottom:1px solid #8886}ol{margin:0;padding:1em 0 1em ${String(last).length + 2}ch}li{min-height:1.65em;padding:0 10px;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4;unicode-bidi:plaintext}li::marker{color:#888}.active,:target{background:#ff92462b;box-shadow:inset 3px 0 #db6632}</style>${header.outerHTML}${list.outerHTML}</html>`;
  return new File([html], base(path) + ".html", { type: "text/html" });
}

function shareSource() {
  if (!loaded || !lines.length || viewer.hidden)
    return notify("Open source text to share it");
  const path = file,
    link = location.href;
  const selection = selectedSource;
  const min = selection?.line ?? 1;
  const max = selection?.endLine ?? lines.length;
  // Capture partial lines before focus moves. Gutter selections can span the
  // entire file, so defer slicing them until the export range is confirmed.
  const source = selection?.range ? selectedLines() : lines;
  const origin = selection?.range ? min : 1;
  const body = modal("Share source", "share", "export");
  const copy = button("Copy local line link", async () => {
    try {
      await navigator.clipboard.writeText(link);
      copy.textContent = "Copied";
    } catch {
      const input = element("input", "");
      input.value = link;
      input.readOnly = true;
      body.prepend(input);
      input.select();
    }
  });
  const first = element("input", ""),
    last = element("input", "");
  for (const [input, label] of [
    [first, "First line"],
    [last, "Last line"],
  ]) {
    input.type = "number";
    input.min = min;
    input.max = max;
    input.setAttribute("aria-label", label);
  }
  const range = element("div", "", "lineRange");
  if (selection || lines.length <= 5000) {
    first.value = min;
    last.value = Math.min(max, min + 4999);
  } else {
    first.value = Math.max(1, current - 49);
    last.value = Math.min(lines.length, current + 51);
  }
  const from = element("label", "First line");
  const to = element("label", "Last line");
  from.append(first);
  to.append(last);
  range.append(from, glyph("arrow-right", 17), to);
  const error = element("p", "");
  error.setAttribute("role", "alert");
  async function save(native) {
    error.textContent = "";
    const a = first.valueAsNumber,
      b = last.valueAsNumber;
    if (
      file !== path ||
      !loaded ||
      !first.checkValidity() ||
      !last.checkValidity() ||
      !(a <= b) ||
      b - a >= 5000
    ) {
      error.textContent =
        selection && b - a < 5000
          ? "Choose lines within your selection (" + min + "–" + max + ")."
          : "Select between 1 and 5,000 lines from this file.";
      return;
    }
    try {
      const data = snapshot(path, a, source.slice(a - origin, b - origin + 1));
      if (native) {
        if (!navigator.canShare?.({ files: [data] })) throw Error();
        await navigator.share({ files: [data] });
      } else {
        const anchor = element("a", "");
        anchor.download = data.name;
        anchor.href = URL.createObjectURL(data);
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
      }
      $("dialog").close();
    } catch (e) {
      if (e.name !== "AbortError")
        error.textContent = "Sharing unavailable. Download the file instead.";
    }
  }
  const download = button("Download offline HTML", () => save(false));
  download.className = "action";
  const local = element("div", "", "localLink");
  local.append(
    element(
      "p",
      "The local link opens the entire file while Lumen is running.",
    ),
    copy,
  );
  const title = element("h3", base(path));
  title.prepend(fileIcon(path));
  const actions = dialogActions(download);
  download.prepend(glyph("export", 16));
  body.append(
    title,
    range,
    element(
      "p",
      max - min >= 5000
        ? "Share up to 5,000 lines at a time. Check the range before sharing."
        : "The HTML includes the file name and selected text. Notes stay private.",
    ),
    error,
    actions,
    local,
  );
  if (
    navigator.canShare?.({
      files: [new File([""], "source.html", { type: "text/html" })],
    })
  )
    actions.prepend(button("Send to device", () => save(true)));
}
async function editableText(path, stamp) {
  let original,
    bom = "",
    eol = "\n";
  const response = await localAPI("/api/file?path=" + encode(path));

  if (!response.ok || (response.headers.get("X-Revision") !== stamp && stamp))
    throw Error("Source changed. Refresh before editing.");
  const data = await response.arrayBuffer();
  if (data.byteLength > 1048576) throw Error("Editing is limited to 1 MiB");
  original = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data);
  if (original.startsWith("\uFEFF")) {
    bom = "\uFEFF";
    original = original.slice(1);
  }
  if (original.includes("\r")) {
    if (/\r(?!\n)|(?<!\r)\n/.test(original))
      throw Error("Cannot edit mixed or legacy line endings");
    eol = "\r\n";
    original = original.replaceAll(eol, "\n");
  }
  return { original, bom, eol, stamp: response.headers.get("X-Revision") };
}
function saveText(target, stamp, body) {
  return localAPI("/api/save?path=" + encode(target), {
    method: "POST",
    headers: {
      "X-Revision": stamp,
      "X-Lumen": "1",
      "X-Workspace": workspace,
    },
    body,
  });
}
async function editSource(create) {
  if (!editable || (!create && (!loaded || viewer.hidden)))
    return notify("Open source text before editing");
  const path = create ? "" : file,
    stamp = create ? "new" : revision,
    active = request;
  const editor = $("editor"),
    draft = $("draft"),
    name = $("editPath"),
    status = $("editStatus"),
    save = $("saveBtn");
  let original = "",
    bom = "",
    eol = "\n";
  if (!create) {
    try {
      ({ original, bom, eol } = await editableText(path, stamp));
    } catch (error) {
      if (active === request) notify(error.message);
      return;
    }
  }
  if (editor.open || $("dialog").open || active !== request || save.disabled)
    return;
  name.value = path;
  name.readOnly = !create;
  draft.value = original;
  status.textContent =
    "UTF-8 · " + (eol === "\n" ? "LF" : "CRLF") + " · 1 MiB maximum";
  $("editorTitle").replaceChildren(
    glyph(create ? "file-plus" : "pencil-simple"),
    create ? "New file" : "Edit source",
  );
  const dirty = () => name.value !== path || draft.value !== original;
  const warn = (e) => {
    if (dirty()) {
      e.preventDefault();
      e.returnValue = true;
    }
  };
  const close = () => {
    if (save.disabled) return;
    if (!dirty()) return finish();
    const body = modal("Discard unsaved changes?", "discard", "pencil-simple");
    const keep = button("Keep editing", () => $("dialog").close());
    const discard = button("Discard changes", () => {
      $("dialog").close();
      finish();
    });
    discard.className = "action";
    body.append(
      element(
        "p",
        "You’ll lose the changes to " + (name.value || "this draft") + ".",
      ),
      dialogActions(keep, discard),
    );
    keep.focus();
  };
  window.addEventListener("beforeunload", warn);
  function finish() {
    editor.inert = true;
    editor.close();
    window.removeEventListener("beforeunload", warn);
    draft.value = "";
    save.onclick =
      editor.oncancel =
      editor.onkeydown =
      $("cancelEdit").onclick =
        null;
  }
  editor.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  $("cancelEdit").onclick = close;
  editor.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      save.click();
    }
  };
  save.onclick = async () => {
    const target = name.value;
    if (
      !target ||
      target.includes("\\") ||
      target.split("/").some((p) => !p || p.startsWith("."))
    ) {
      status.textContent = "Enter a visible file path in an existing folder.";
      return;
    }
    if (!dirty()) return finish();
    const body =
      bom + (eol === "\n" ? draft.value : draft.value.replaceAll("\n", eol));
    if (new Blob([body]).size > 1048576) {
      status.textContent = "Too large to save. Maximum 1 MiB.";
      return;
    }
    save.disabled = draft.readOnly = name.readOnly = true;
    status.textContent = "Saving…";
    try {
      const res = await saveText(target, stamp, body);
      if (!res.ok) {
        status.textContent =
          res.status === 409
            ? "File changed or already exists. Copy your draft before reloading."
            : res.status === 403
              ? "Editing denied. Check file permissions."
              : "Could not save. Check the path and folder permissions.";
        return;
      }
      finish();
      panels();
      await openFile(target, create ? 1 : current + 1, create);
      if (create) await index();
      if (mode === "gitBtn") showGit();
      notify("Saved " + base(target));
    } catch {
      status.textContent = "Save not confirmed. Check the file on disk.";
    } finally {
      save.disabled = draft.readOnly = false;
      name.readOnly = !create;
    }
  };
  editor.inert = false;
  editor.showModal();
  if (create) name.focus();
  else {
    draft.focus();
    let offset = 0;
    for (let n = 0; n < current; n++) offset += lines[n].length + 1;
    draft.setSelectionRange(offset, offset);
    draft.scrollTop = current * height - draft.clientHeight / 3;
  }
}
