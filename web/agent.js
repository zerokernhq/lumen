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
  let count = before.split("\n").length;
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
  // Match the entire response first, then keep unchanged edges as diff context.
  const proposed = after === "" ? [] : after.split("\n");
  let offset = 0;
  while (
    count &&
    offset < proposed.length &&
    lines[start] === proposed[offset]
  ) {
    start++;
    count--;
    offset++;
  }
  while (
    count &&
    proposed.length > offset &&
    lines[start + count - 1] === proposed.at(-1)
  ) {
    proposed.pop();
    count--;
  }
  const replacement = offset ? proposed.slice(offset) : proposed;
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
    ...lines.slice(start, start + count).map((text) => "-" + text),
    ...(added ? ["+" + replacement.join("\n+")] : []),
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
  const body = modal("Refine with " + provider, "refine", "note-pencil");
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
      batch: task.batch,
      queue: task.queue,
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
    hint,
    dialogActions(
      button("Cancel", () => $("dialog").close()),
      send,
    ),
  );
  area.focus();
}
function agentComment(note) {
  return note.endLine > note.line
    ? "Lines " + lineLabel(note) + ": " + note.text
    : note.text;
}
async function sendFix(task, source) {
  if (proposal !== task) return;
  const { note } = task;
  task.send = null;
  task.patch = null;
  if ($("dialog").open && task.panel.isConnected) reviewFix(task);
  try {
    const change = await requestFix(task, {
      path: note.path,
      line: note.line,
      comment: agentComment(note),
      revision: source.stamp,
      history: task.history,
    });
    prepareFix(task, source, change);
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
  const body = modal(provider + " · Review request", "request", "chat-text");
  const panel = (task.panel = element("section", "", "fix"));
  body.append(panel);
  panel.append(
    element("p", note.path + ":" + lineLabel(note)),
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
    const status = (task.status = element(
      "p",
      task.progress ||
        "Waiting for " + provider + ". Reopen this note to check the result.",
    ));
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
  if (task.batch)
    heading.textContent =
      note.path +
      " · " +
      (task.batch.length - task.queue.length) +
      "/" +
      task.batch.length;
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
    if (clear) proposal = task.queue?.shift();
    page.remove();
    for (const el of background) el.inert = false;
    syncPanels();
    active?.focus({ preventScroll: true });
    if (clear && proposal) reviewFix(proposal);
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

async function requestFix(task, payload) {
  const { provider } = task;
  const headers = {
    "X-Workspace": workspace,
    "X-Lumen": "1",
    "X-Agent": provider.toLowerCase(),
    "Content-Type": "application/json",
  };
  const signal = AbortSignal.timeout(90000);
  const post = (data, stream = false) =>
    localAPI("/api/suggest", {
      method: "POST",
      headers: stream ? { ...headers, Accept: "text/event-stream" } : headers,
      signal,
      body: JSON.stringify(data),
    });
  const body = JSON.stringify(payload);
  if (new Blob([body]).size > 32768)
    throw Error("Reduce the combined note size to 32 KiB.");
  function progress(event) {
    task.progress = event.done
      ? "Checking sources"
      : event.bytes
        ? "Receiving suggestion · " + formatCount(event.bytes) + " B"
        : event.started
          ? provider + " is reviewing"
          : "Queued";
    if (task.status) task.status.textContent = task.progress;
  }
  let response = await post(payload);
  let watch = true;
  while (response.status === 202) {
    const { token } = await response.json();
    if (!token) throw Error("Request expired. Try again.");
    if (!watch) await new Promise((done) => setTimeout(done, 500));
    response = await post({ token }, watch);
    watch = false;
    if (response.status === 202 && response.headers.has("X-Agent-Bytes"))
      progress({
        bytes: Number(response.headers.get("X-Agent-Bytes")),
        started: response.headers.get("X-Agent-Started") === "true",
      });
    if (response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
      try {
        const reader = response.body
          .pipeThrough(new TextDecoderStream())
          .getReader();
        let lines = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          lines += value;
          const frames = lines.split("\n");
          lines = frames.pop();
          for (const frame of frames) {
            if (!frame.startsWith("data:")) continue;
            const event = JSON.parse(frame.slice(5));
            progress(event);
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
      }
      response = await post({ token });
    }
  }
  if (!response.ok)
    throw Error(
      (await response.text()).slice(0, 300) ||
        "No fix returned. Check the agent configuration.",
    );
  return response.json();
}
function prepareFix(task, source, change) {
  const { note } = task;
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
}

function chooseBatch() {
  const body = modal("Batch fixes", "batch", "stack-simple");
  const eligible = notes.filter((n) => !n.patch && !n.resolved && n.revision);
  if (new Set(eligible.map((n) => n.path)).size < 2) {
    body.append(
      element(
        "p",
        "Save line notes in two or more source files to start a batch.",
      ),
    );
    return;
  }
  const selected = new Map();
  body.append(
    element(
      "p",
      "Select one note per file, up to eight. Each sends its text, file path and up to 61 local lines to " +
        agent +
        ". Review each fix before saving.",
      "agentHint",
    ),
  );
  const send = button("", () =>
    sendBatch([...selected.values()].map((entry) => entry.note)),
  );
  send.className = "action";
  const refresh = () => {
    send.textContent = "Send " + selected.size + " to " + agent;
    send.disabled = selected.size < 2;
  };
  for (const note of eligible) {
    const label = element("label", "", "batchNote");
    const check = element("input", "");
    check.type = "checkbox";
    check.checked = selected.size < 8 && !selected.has(note.path);
    const entry = { note, check };
    if (check.checked) selected.set(note.path, entry);
    check.onchange = () => {
      if (!check.checked) selected.delete(note.path);
      else if (selected.has(note.path) || selected.size < 8) {
        const old = selected.get(note.path);
        if (old) old.check.checked = false;
        selected.set(note.path, entry);
      } else {
        check.checked = false;
        notify("Choose up to eight files.");
      }
      refresh();
    };
    const description = element("span", note.text);
    description.prepend(element("strong", note.path + ":" + lineLabel(note)));
    label.append(check, description);
    body.append(label);
  }
  refresh();
  body.append(dialogActions(send));
}
async function sendBatch(batch) {
  if (proposal) return;
  const queue = [];
  const task = (proposal = { note: batch[0], provider: agent, batch, queue });
  reviewFix(task);
  try {
    styles("diff");
    await load("diff");
    const sources = [];
    for (const note of batch) {
      if (!notes.includes(note) || !paths.includes(note.path))
        throw Error("Open the source to check this note first.");
      sources.push(await editableText(note.path, note.revision));
    }
    const changes = await requestFix(task, {
      requests: batch.map((n) => ({
        path: n.path,
        line: n.line,
        revision: n.revision,
        comment: agentComment(n),
      })),
    });
    if (changes.length !== batch.length) throw Error("Incomplete batch.");
    for (const [i, note] of batch.entries()) {
      const current = i === 0 ? task : { note, provider: agent, batch, queue };
      current.stamp = sources[i].stamp;
      prepareFix(current, sources[i], changes[i]);
      if (i !== 0) queue.push(current);
    }
  } catch (error) {
    task.error = error.message;
  }
  refreshFix(task);
}
