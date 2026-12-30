"use strict";
function replaceLines(source, line, change) {
  const { before, after, summary } = change;
  if (
    typeof before !== "string" ||
    typeof after !== "string" ||
    typeof summary !== "string" ||
    before === after ||
    /[\r\0]/.test(before + after) ||
    before.endsWith("\n") ||
    after.endsWith("\n")
  )
    throw Error("The agent returned an invalid change.");
  const terminated = source.endsWith("\n");
  const lines = (terminated ? source.slice(0, -1) : source).split("\n");
  const count = before.split("\n").length;
  let start = -1;
  if (count <= 61) {
    for (
      let i = Math.max(0, line - count);
      i < Math.min(line, lines.length - count + 1);
      i++
    ) {
      if (lines.slice(i, i + count).join("\n") !== before) continue;
      if (start !== -1)
        throw Error("Multiple matches. Request a more specific fix.");
      start = i;
    }
  }
  if (start < 0) throw Error("The proposed lines do not match this comment.");
  const replacement = after === "" ? [] : after.split("\n");
  const added = replacement.length;
  const first = Math.max(0, start - 3);
  const last = Math.min(lines.length, start + count + 3);
  const visible = last - first;
  const prefix = lines.slice(first, start);
  const suffix = lines.slice(start + count, last);
  const patch = [
    "@@ -" +
      (first + 1) +
      "," +
      visible +
      " +" +
      (first + 1) +
      "," +
      (visible - count + added) +
      " @@",
    ...prefix.map((text) => " " + text),
    "-" + before.replaceAll("\n", "\n-"),
    ...(added ? ["+" + after.replaceAll("\n", "\n+")] : []),
    ...suffix.map((text) => " " + text),
  ].join("\n");
  const output = lines
    .slice(0, start)
    .concat(replacement, lines.slice(start + count));
  const text = output.join("\n") + (terminated && output.length ? "\n" : "");
  return { text, added, removed: count, patch };
}
function refreshFix(task) {
  if (proposal !== task) return;
  if (mode === "notesBtn") showNotes();
  refreshReview?.();
  if ($("dialog").open && task.panel.isConnected) reviewFix(task);
  else notify(fixLabel(task.note) + " · " + base(task.note.path));
}
async function suggestFix(note) {
  const task = (proposal = { note, provider: agent });
  reviewFix(task);
  try {
    let stamp = note.revision;
    if (!note.patch && !stamp && file === note.path && loaded) stamp = revision;
    if (!note.patch && !stamp)
      throw Error("Open the source file to confirm this line first.");
    if (!paths.includes(note.path))
      throw Error("Open a local checkout with this file to request a fix.");
    styles("diff");
    const [source] = await Promise.all([
      editableText(note.path, stamp),
      load("diff"),
    ]);
    task.stamp = source.stamp;
    if (!task.stamp) throw Error("Source revision unavailable.");
    if (note.patch) {
      const context = patchContexts.get(note);
      if (!context)
        throw Error(
          "Open this note from its diff line to verify the local code.",
        );
      const rows = source.original.split("\n");
      if (context.some(([n, text]) => rows[n - 1] !== text))
        throw Error(
          "This diff does not match your local checkout. Nothing was sent.",
        );
      const start = Math.max(0, note.line - 31);
      const local = rows.slice(start, note.line + 30);
      const range = start + 1 + "," + local.length;
      task.patch =
        "@@ -" +
        range +
        " +" +
        range +
        " @@\n" +
        local.map((text) => " " + text).join("\n");
      task.send = () => sendFix(task, source);
      refreshFix(task);
    } else await sendFix(task, source);
  } catch (error) {
    task.error = error.message;
    refreshFix(task);
  }
}
function refineFix(task, close) {
  const { note, provider, change, stamp } = task;
  const body = modal("Refine with " + provider);
  const area = element("textarea", "");
  area.placeholder = "What should change?";
  area.setAttribute("aria-label", "Follow-up");
  const hint = element(
    "p",
    "Sends your line note, file path, local excerpt and up to four rounds of feedback with suggestion previews to " +
      provider +
      ". Follow-ups stay out of saved notes.",
    "agentHint",
  );
  const send = button("Send follow-up", async () => {
    const followup = area.value.trim();
    if (!followup || new Blob([followup]).size > 2048) {
      area.setCustomValidity("Enter a follow-up of up to 2 KiB.");
      area.reportValidity();
      return;
    }
    const replacement =
      new Blob([change.after]).size <= 1024
        ? change.after
        : [...change.after.slice(0, 480)].slice(0, 240).join("") +
          "… [truncated]";
    const history = [
      ...(task.history || []).slice(-3),
      { summary: change.summary, replacement, followup },
    ];
    const next = (proposal = {
      note,
      provider,
      stamp,
      history,
      previous: task,
    });
    close(false);
    reviewFix(next);
    try {
      await sendFix(next, await editableText(note.path, stamp));
    } catch (error) {
      next.error = error.message;
      refreshFix(next);
    }
  });
  send.className = "action";
  area.oninput = () => area.setCustomValidity("");
  area.onkeydown = (e) => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      send.click();
    }
  };
  body.append(
    area,
    button("Cancel", () => $("dialog").close()),
    send,
    hint,
  );
  area.focus();
}
async function sendFix(task, source) {
  if (proposal !== task) return;
  const { note, provider } = task;
  task.send = null;
  task.patch = null;
  if ($("dialog").open && task.panel.isConnected) reviewFix(task);
  try {
    const headers = {
      "X-Workspace": workspace,
      "X-Lumen": "1",
      "X-Agent": provider.toLowerCase(),
      "Content-Type": "application/json",
    };
    const signal = AbortSignal.timeout(90000);
    const post = (data) =>
      localAPI("/api/suggest", {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify(data),
      });
    let response = await post({
      path: note.path,
      line: note.line,
      comment: note.text,
      revision: source.stamp,
      history: task.history,
    });
    while (response.status === 202) {
      const { token } = await response.json();
      if (!token) throw Error("Request expired. Try again.");
      await new Promise((done) => setTimeout(done, 500));
      response = await post({ token });
    }
    if (!response.ok)
      throw Error(
        (await response.text()).slice(0, 300) ||
          "No fix returned. Check the agent configuration.",
      );
    const change = await response.json();
    const result = replaceLines(source.original, note.line, change);
    const body = source.bom + result.text.replaceAll("\n", source.eol);
    if (new Blob([body]).size > 1048576)
      throw Error("The proposed file exceeds 1 MiB.");
    task.body = body;
    task.added = result.added;
    task.removed = result.removed;
    task.patch = result.patch;
    task.change = change;
    delete task.previous;
  } catch (error) {
    task.error = error.message;
  }
  refreshFix(task);
}
function reviewFix(task) {
  const { note, provider } = task;
  if (!task.error && (task.change || task.send)) {
    if ($("dialog").open) $("dialog").close();
    showFixView(task);
    return;
  }
  const body = modal(provider + " · Review request");
  const panel = (task.panel = element("section", "", "fix"));
  body.append(panel);
  panel.append(
    element("p", note.path + ":" + note.line),
    element("strong", note.text),
  );
  if (task.error) {
    const error = element("p", task.error);
    error.setAttribute("role", "alert");
    panel.append(error);
    if (task.previous)
      panel.append(
        button("Back to fix", () => {
          proposal = task.previous;
          reviewFix(proposal);
        }),
      );
    panel.append(
      button("Back to note", () => {
        proposal = undefined;
        editNote(note);
        if (mode === "notesBtn") showNotes();
        refreshReview?.();
      }),
    );
  } else {
    const status = element(
      "p",
      "Waiting for " + provider + ". Reopen this note to check the result.",
    );
    status.setAttribute("role", "status");
    panel.append(
      status,
      button("Continue reviewing", () => $("dialog").close()),
    );
  }
  $("dismiss").focus({ preventScroll: true });
  body.scrollTop = 0;
}

function showFixView(task) {
  const { note, change, provider } = task;
  const page = (task.panel = element("section", ""));
  page.id = "fixView";
  page.setAttribute(
    "aria-label",
    change ? "Review suggested fix" : "Review local context",
  );
  const background = Array.from(
    document.querySelectorAll(
      "body > :is(header,aside,main,footer,button):not([inert])",
    ),
  );
  const active = document.activeElement;
  const top = element("div", "", "fixTop");
  const back = button("Back", () => close(false));
  back.prepend(glyph("arrow-left", 16));
  const heading = element(
    "b",
    change ? provider + " · Suggested fix" : "Share with " + provider,
  );
  const totals = element("div", "", "fixTotals");
  top.append(back, heading, totals);
  const context = element("details", "");
  const summary = element(
    "summary",
    change ? change.summary : "Check the lines you’re sharing with " + provider,
  );
  summary.prepend(glyph("caret-right", 15));
  context.append(summary, element("p", note.text));
  for (const turn of task.history || []) {
    context.append(
      element("p", provider + " · " + turn.summary),
      element("p", "You · " + turn.followup),
    );
  }
  const diff = element("div", "");
  diff.id = "fixDiff";
  diff.tabIndex = 0;
  const controls = element("div", "", "fixControls");
  const hint = element(
    "span",
    change
      ? "Applies to your local file only"
      : "Includes your comment and file path",
  );
  const cancel = button(change ? "Discard fix" : "Cancel", () => close(true));
  const refine = button("Refine", () => refineFix(task, close));
  const confirm = button(
    change ? "Apply fix" : "Send to " + provider,
    async () => {
      if (!change) {
        close(false);
        reviewFixPending();
        return;
      }
      confirm.disabled =
        cancel.disabled =
        refine.disabled =
        back.disabled =
          true;
      try {
        const res = await saveText(note.path, task.stamp, task.body);
        if (!res.ok)
          throw Error(
            res.status === 409
              ? "File changed. Review the latest source before trying again."
              : "Could not save this fix. Check file permissions.",
          );
      } catch (error) {
        back.disabled = false;
        close(false);
        task.error = error.message;
        reviewFix(task);
        return;
      }
      back.disabled = false;
      close(true);
      const resolved = updateNote(note, { ...note, resolved: true });
      if (file === note.path && $("reviewHead").hidden)
        await openFile(file, note.line);
      notify(
        resolved
          ? "Fix applied locally · note resolved"
          : "Fix applied locally · could not resolve note",
      );
    },
  );
  function reviewFixPending() {
    const send = task.send;
    task.send = null;
    reviewFix(task);
    send();
  }
  confirm.className = "action";
  if (change) confirm.prepend(glyph("check", 16));
  controls.append(hint, cancel);
  if (change) controls.append(refine);
  controls.append(confirm);
  page.append(top, context, diff, controls);
  function close(clear) {
    if (back.disabled) return;
    if (clear) proposal = undefined;
    page.remove();
    for (const el of background) el.inert = false;
    syncPanels();
    active?.focus({ preventScroll: true });
    if (mode === "notesBtn") showNotes();
    refreshReview?.();
  }
  page.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(false);
    }
  };
  document.body.append(page);
  for (const el of background) el.inert = true;
  if (change)
    totals.append(
      element("span", "+" + formatCount(task.added), "added"),
      element("span", "−" + formatCount(task.removed), "removed"),
    );
  window.renderDiff(diff, task.patch, note.path);
  back.focus({ preventScroll: true });
}
