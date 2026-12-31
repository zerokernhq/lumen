"use strict";
let reviewing = false;
let comparison = "",
  inspection = 0;
async function git(op, path, ref = "") {
  const params = new URLSearchParams({ op });
  if (path) params.set("path", path);
  if (ref) params.set("base", ref);
  const response = await localAPI("/api/git?" + params);
  if (!response.ok) throw Error((await response.text()) || "Git unavailable");
  if (op === "commit")
    return {
      text: await response.text(),
      hidden: Number(response.headers.get("X-Lumen-Hidden")),
    };
  return ["status", "compare", "review", "commits", "ahead"].includes(op)
    ? response.json()
    : response.text();
}
async function inspectGit(op, path, commit = "") {
  const selected = request,
    seq = ++inspection;
  try {
    const isPatch = op === "diff" || op === "reviewDiff" || op === "commit";
    const data = await git(op, path, commit || (isPatch ? comparison : ""));
    const text = op === "commit" ? data.text : data;
    if (isPatch) {
      styles("diff");
      await load("diff");
    }
    if (selected !== request || mode !== "gitBtn" || seq !== inspection) return;
    panels();
    const target = $("preview");
    message("");
    target.replaceChildren();
    target.hidden = false;
    target.scrollTop = 0;
    viewer.hidden = true;
    drawMap();
    $("previewBtn").hidden = false;
    $("previewBtn").textContent = "Source";
    $("bar").hidden = true;
    if (isPatch) {
      if (data.hidden && !text.trim()) {
        target.append(element("p", hiddenMessage(data.hidden)));
        return;
      }
      window.renderDiff(
        target,
        text,
        path || commit.slice(0, 12),
        op === "commit" ? null : (line) => openFile(path, line, true),
      );
      if (data.hidden) target.prepend(element("p", hiddenMessage(data.hidden)));
    } else {
      const pre = element("pre", "", "diff");
      pre.textContent = text.split("\n", 10000).join("\n");
      target.append(
        element("p", op + " · " + (path || "HEAD") + " · first 10,000 lines"),
        pre,
      );
    }
  } catch (err) {
    notify(err.message);
  }
}
async function commits(ahead = false, base = "", tracking = null) {
  const token = (gitRequest = {});
  results.replaceChildren();
  try {
    const entries = await git(ahead ? "ahead" : "commits", null, base);
    if (mode !== "gitBtn" || token !== gitRequest) return;
    results.replaceChildren(button("Back to changes", showGit));
    if (tracking)
      results.append(
        element(
          "p",
          "Unpushed to " +
            tracking.upstream +
            (tracking.ahead > entries.length
              ? " · latest " + entries.length
              : ""),
        ),
      );
    for (const entry of entries) {
      const b = button(entry.subject || entry.id.slice(0, 10), () =>
        tracking
          ? openPatch(
              "commit " + entry.id,
              () => git("commit", null, entry.id),
              null,
              { entry, tracking },
            )
          : inspectGit("commit", null, entry.id),
      );
      b.append(
        element(
          "small",
          entry.id.slice(0, 8) + " · " + entry.author + " · " + entry.date,
        ),
      );
      results.append(b);
    }
    if (!entries.length) results.append(element("p", "No commits yet"));
  } catch (e) {
    if (mode === "gitBtn" && token === gitRequest)
      results.replaceChildren(
        button("Back to changes", showGit),
        element("p", e.message),
      );
  }
}
async function updateStage(path, op, btn) {
  btn.disabled = true;
  try {
    const res = await localAPI(
      "/api/stage?" + new URLSearchParams({ op, path }),
      {
        method: "POST",
        headers: { "X-Lumen": "1", "X-Workspace": workspace },
      },
    );
    if (!res.ok) throw Error((await res.text()) || "Index change refused");
    notify(op === "stage" ? "File staged" : "File unstaged");
    if (mode === "gitBtn") showGit();
  } catch (e) {
    notify(e.message);
  } finally {
    btn.disabled = false;
  }
}
function terminalActions(url = "", withNotes = false) {
  const body = modal(
    url ? "Review in terminal" : "Git in terminal",
    "terminal",
    "command",
  );
  body.append(
    element(
      "p",
      "Run a command to preview it, then check the details before confirming in your terminal.",
    ),
  );
  const commands = [];
  if (url) {
    if (withNotes) {
      body.append(
        element(
          "p",
          "Export the review first. Run the command beside lumen-notes.json. Resolved notes are skipped.",
        ),
      );
      commands.push([
        "Publish notes",
        "--comment " + url + " lumen-notes.json",
      ]);
      if (url.startsWith("https://github.com/"))
        commands.push([
          "Request changes",
          "--request-changes " + url + " lumen-notes.json",
        ]);
    }
    commands.push(
      ["Approve", "--approve " + url],
      ["Merge", "--merge " + url],
      ["Squash and merge", "--squash " + url],
    );
  } else {
    body.append(
      element(
        "p",
        "Run in the trusted checkout. Push targets the current upstream. Replace BASE with a local branch or tracking ref.",
      ),
    );
    commands.push(
      ["Push to upstream", "--push ."],
      ["Rebase", "--rebase . BASE"],
    );
  }
  for (const [label, command] of commands) {
    const details = commandHelp(label, commandSnippet("", "lumen " + command));
    details.name = "terminalAction";
    body.append(details);
  }
}
async function reviewChanges() {
  if (document.body.classList.contains("reviewing")) {
    if (mode === "gitBtn" && returnToPatch) returnToPatch();
    return;
  }
  results.replaceChildren();
  if (!gitEnabled) {
    results.append(
      element(
        "p",
        "Open a review link from GitHub, GitLab, Codeberg or Bitbucket, or choose a local patch.",
      ),
    );
    if (!document.body.hasAttribute("data-shared")) {
      const local = element("section", "", "localReview");
      const title = element("h3", "Local changes");
      title.prepend(glyph("git-branch", 16));
      local.append(
        title,
        element(
          "p",
          "Run from a trusted checkout to compare branches and inspect changes.",
        ),
        commandSnippet("Git", "lumen . --git"),
      );
      results.append(local);
    }
    return;
  }
  const token = (gitRequest = {});
  results.replaceChildren();
  try {
    const status = await git(
      comparison ? (reviewing ? "review" : "compare") : "status",
      null,
      comparison,
    );
    if (gitRequest !== token || mode !== "gitBtn") return;
    changes = new Map(status.files.map((f) => [f.path, f.status]));
    tabBar();
    const ref = element("input", "");
    ref.placeholder = "Compare with branch or tag";
    ref.setAttribute("aria-label", "Compare with");
    ref.value = comparison;
    const refs = element("datalist", "");
    refs.id = "refs";
    ref.setAttribute("list", "refs");
    ref.onfocus = async () => {
      if (refs.children.length) return;
      try {
        for (const branch of (await git("refs"))
          .trim()
          .split("\n")
          .slice(0, 500))
          refs.append(new Option(branch, branch));
      } catch {
        notify("No local branches available");
      }
    };
    const compare = (review = false) => {
      reviewing = review;
      if (review && !ref.value.trim()) {
        ref.focus();
        notify("Choose a base branch first");
        return;
      }
      comparison = ref.value.trim();
      showGit();
    };
    ref.onkeydown = (e) => {
      if (!e.isComposing && e.key === "Enter") compare();
    };
    const prefer = element("input", "");
    prefer.type = "checkbox";
    prefer.checked = read("sourceFirst", false);
    prefer.onchange = () => write("sourceFirst", prefer.checked);
    const label = element("label", "");
    label.append(prefer, " Open source first");
    const ahead = button("Commits ahead of base", () => {
      const base = ref.value.trim();
      commits(true, base, !base && status.ahead ? status : null);
    });
    ref.oninput = () => {
      const unpushed = !ref.value.trim() && status.ahead;
      ahead.textContent = unpushed
        ? "Unpushed commits · " + status.ahead
        : "Commits ahead of base";
      if (unpushed) ahead.append(element("small", status.upstream));
    };
    ref.oninput();
    results.replaceChildren(
      ref,
      refs,
      button("Compare working tree", () => compare()),
      button("Review branch from merge base", () => compare(true)),
      button(comparison ? "Reset to HEAD" : "Refresh changes", () => {
        comparison = "";
        showGit();
      }),
      button("Commit history", () => commits()),
      ahead,
      button("Git in terminal", () => terminalActions()),
      button("Blame active file", () => inspectGit("blame", file)),
      element(
        "p",
        (reviewing && comparison ? "Branch since " : "") +
          status.branch +
          " · " +
          changes.size +
          (status.hidden ? " visible changes" : " changes"),
      ),
      label,
    );
    if (status.hidden)
      results.append(element("p", hiddenMessage(status.hidden)));
    const list = status.files;
    if (editable && !comparison && list.some((f) => f.staged)) {
      const review = button("Review staged files", async () => {
        const headers = {
          "X-Lumen": "1",
          "X-Workspace": workspace,
          "Content-Type": "application/json",
        };
        async function post(op, payload) {
          const res = await localAPI("/api/stage?op=" + op, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
          });
          if (!res.ok) throw Error((await res.text()) || "Commit refused");
          return res;
        }
        review.disabled = true;
        try {
          const { files, branch, head, tree, patch } = await (
            await post("preview")
          ).json();
          if (!patch)
            throw Error("No staged diff available. Review the index in Git.");
          styles("diff");
          await load("diff");
          if (
            gitRequest !== token ||
            mode !== "gitBtn" ||
            $("dialog").open ||
            $("editor").open
          )
            return;
          const body = modal("Commit to " + branch, "commit", "git-commit");
          const paths = element(
            "pre",
            files.map((f) => f.status + "  " + f.path).join("\n"),
            "agentHint",
          );
          const staged = element("div", "", "stagedDiff");
          staged.tabIndex = 0;
          staged.setAttribute("role", "region");
          staged.setAttribute("aria-label", "Staged diff");
          window.renderDiff(staged, patch, "Staged changes", null);
          const info = element(
            "p",
            "Only staged changes will be committed. Local only, unsigned, without hooks.",
            "agentHint",
          );
          const message = element("textarea", "");
          message.setAttribute("aria-label", "Commit message");
          message.placeholder = "Commit message";
          message.maxLength = 8192;
          const error = element("p", "", "agentHint");
          error.setAttribute("role", "alert");
          const cancel = button("Cancel", () => $("dialog").close());
          const submit = button("Commit locally", async () => {
            if (!message.value.trim() || submit.disabled) return;
            submit.disabled = cancel.disabled = message.readOnly = true;
            error.textContent = "";
            try {
              const result = await post("commit", {
                head,
                tree,
                branch,
                message: message.value.trim(),
              });
              const id = await result.text();
              if (submit.isConnected) $("dialog").close();
              notify("Committed locally · " + id.slice(0, 8));
              if (mode === "gitBtn") showGit();
            } catch (e) {
              cancel.disabled = message.readOnly = false;
              error.textContent = e.message;
              if (!submit.isConnected || !$("dialog").open) notify(e.message);
            }
          });
          submit.className = "action";
          submit.disabled = true;
          message.oninput = () => (submit.disabled = !message.value.trim());
          body.append(
            paths,
            staged,
            message,
            info,
            error,
            dialogActions(cancel, submit),
          );
          message.focus();
        } catch (e) {
          notify(e.message);
        } finally {
          review.disabled = false;
        }
      });
      results.append(review);
    }
    let at = 0;
    function more() {
      for (const { path, status, staged, unstaged } of list.slice(
        at,
        at + 150,
      )) {
        const source = () => openFile(path, 1, true);
        const diff = () =>
          inspectGit(reviewing && comparison ? "reviewDiff" : "diff", path);
        results.append(
          button((staged ? "Staged · " : "") + status + "  " + path, () =>
            status === "?" || (prefer.checked && !status.includes("D"))
              ? source()
              : diff(),
          ),
        );
        if (!status.includes("D") && status !== "?") {
          const other = button("Switch view", () =>
            prefer.checked ? diff() : source(),
          );
          other.textContent = prefer.checked ? "View diff" : "View source";
          prefer.addEventListener(
            "change",
            () =>
              (other.textContent = prefer.checked
                ? "View diff"
                : "View source"),
          );
          results.append(other);
        }
        if (editable && !comparison) {
          const controls = element("div", "", "index-actions");
          for (const op of ["stage", "unstage"].filter((key) =>
            key === "stage" ? unstaged : staged,
          )) {
            const b = button(op === "stage" ? "Stage" : "Unstage", () =>
              updateStage(path, op, b),
            );
            b.title = b.textContent + " " + path;
            controls.append(b);
          }
          results.append(controls);
        }
      }
      at += 150;
      if (at < list.length) {
        const next = button("More changes", () => {
          next.remove();
          more();
        });
        results.append(next);
      }
    }
    more();
  } catch (err) {
    if (gitRequest !== token || mode !== "gitBtn") return;
    results.replaceChildren(
      element("p", err.message),
      button("Retry with HEAD", () => {
        comparison = "";
        showGit();
      }),
    );
  }
}

$("linkBtn").prepend(glyph("git-pull-request", 16));
$("patchBtn").prepend(glyph("file-code", 16));
$("patchBtn").onclick = () => $("patchInput").click();
$("patchInput").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (file.size > 4194304) return notify("Patch exceeds 4 MiB");
  await openPatch(file.name, () => file.text());
};
async function openInitialReview() {
  if (
    publicReview ||
    pullURL.startsWith("https://codeberg.org/") ||
    pullURL.startsWith("https://bitbucket.org/")
  ) {
    return openReviewURL(pullURL);
  }
  return openPatch(pullURL, readPatch, readReviewDetails());
}
$("pullBtn").onclick = () =>
  openInitialReview().catch((error) => notify(error.message));

// Git quotes non-ASCII bytes as octal escapes. Decode bytes together so a
// multi-byte filename cannot be mistaken for a sequence of Latin-1 characters.
function patchName(raw) {
  if (raw.length > 16384) throw Error("Patch filename too long");
  if (!raw.startsWith('"')) return raw;
  if (!raw.endsWith('"')) throw Error("Incomplete quoted Git path");
  const escapes = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
  };
  const bytes = [];
  const encoder = new TextEncoder();
  for (const part of raw.slice(1, -1).match(/\\[0-3][0-7]{2}|\\.|[^\\]+/g) ||
    []) {
    if (part[0] !== "\\") bytes.push(...encoder.encode(part));
    else if (part.length === 4) bytes.push(parseInt(part.slice(1), 8));
    else if (Object.hasOwn(escapes, part[1])) bytes.push(escapes[part[1]]);
    else throw Error("Unsupported quoted Git path");
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(bytes),
  );
}
function patchInfo(patch, index) {
  const start = patch.search(/^@@ -/m);
  const header = start < 0 ? patch : patch.slice(0, start);
  const before = patchName(/^--- ([^\t\r\n]+)/m.exec(header)?.[1] || "");
  const after = patchName(/^\+\+\+ ([^\t\r\n]+)/m.exec(header)?.[1] || "");
  const git = header.startsWith("diff --git ");
  let path = after && after !== "/dev/null" ? after : before;
  if (
    git &&
    (before.startsWith("a/") || before === "/dev/null") &&
    (after.startsWith("b/") || after === "/dev/null")
  )
    path = path.slice(2);
  if (!path && git) {
    // Rename-only, empty and binary patches have no ---/+++ pair.
    const rename = /^(?:rename|copy) to (.+)$/m.exec(header);
    const pair =
      /^diff --git ("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/m.exec(
        header,
      );
    if (rename) path = patchName(rename[1]);
    else if (pair) {
      path = patchName(pair[2]);
      if (patchName(pair[1]).startsWith("a/") && path.startsWith("b/"))
        path = path.slice(2);
    } else path = /^diff --git a\/(.+) b\/\1$/m.exec(header)?.[1];
  }
  let add = 0,
    del = 0;
  if (start >= 0)
    for (const line of patch.slice(start).split("\n")) {
      if (line[0] === "+") add++;
      else if (line[0] === "-") del++;
    }
  return { path: path || "Patch " + (index + 1), add, del };
}
function reviewPatches(text) {
  const git = /^diff --git /m.test(text);
  const parts = text.split(git ? /^(?=diff --git )/m : /^(?=diff -\S+ )/m);
  return parts
    .filter((part) => part.startsWith("diff --git ") || /^@@ -/m.test(part))
    .map((part) => {
      // A format-patch signature is outside the final hunk. A real removed
      // "-- " line is prefixed by an additional minus in a unified diff.
      return part.replace(/^-- \r?\n\d+\.\d+[^\n]*\n*$/m, (match, offset) =>
        offset + match.length === part.length ? "" : match,
      );
    });
}
function hiddenMessage(n) {
  return (
    n +
    (n === 1 ? " changed file is hidden" : " changed files are hidden") +
    ". Review in Git for the full diff."
  );
}

async function openPatch(label, readPatch, detailsRequest, localCommit) {
  const token = (gitRequest = {}),
    selected = request;
  inspection++;
  const finish = busy();
  try {
    const data = await readPatch();
    const text = localCommit ? data.text : data;
    if (localCommit && data.hidden && !text.trim()) {
      if (gitRequest === token && mode === "gitBtn")
        results.replaceChildren(
          button("Back to commits", () =>
            commits(true, "", localCommit.tracking),
          ),
          element("p", hiddenMessage(data.hidden)),
        );
      return;
    }
    if (!text.trim()) return notify("This review has no file changes");
    if (!/^diff --git |^@@ -/m.test(text) || text.includes("\0"))
      throw Error("Select a UTF-8 unified diff");
    const patches = reviewPatches(text);
    if (patches.length > 2500) throw Error("Limit the patch to 2,500 files");
    styles("diff");
    const [, fingerprint] = await Promise.all([
      load("diff"),
      crypto.subtle?.digest("SHA-256", new TextEncoder().encode(text)),
    ]);
    if (mode !== "gitBtn" || gitRequest !== token || selected !== request)
      return;
    const digest = Array.from(new Uint8Array(fingerprint)).join("-");
    const key = workspace + ":review:" + label + ":" + digest;
    let head = "";
    function belongs(note) {
      return (
        note.patch === label &&
        (note.fingerprint ?? "") === digest &&
        (!head || note.head === head)
      );
    }
    const saved = fingerprint ? read(key, {}) : {};
    const checked = new Set(saved.checked || []);
    let active = saved.active || 0;
    const paths = patches.map(patchInfo);
    const list = document.createDocumentFragment();
    const count = element("output", "");
    const meter = document.createElement("progress");
    meter.max = paths.length;
    meter.setAttribute("aria-label", "Review progress");
    const filterFiles = element("input", "");
    filterFiles.placeholder = "Filter changed files";
    filterFiles.type = "search";
    filterFiles.enterKeyHint = "done";
    filterFiles.setAttribute("aria-label", "Filter changed files");
    const next = button("Next unreviewed", () => {
      const i = paths.findIndex(
        (_, n) => !checked.has((active + 1 + n) % paths.length),
      );
      if (i >= 0) {
        filterFiles.value = "";
        filterFiles.oninput();
        choices[(active + 1 + i) % paths.length].click();
      }
    });
    next.prepend(glyph("arrow-down", 16));
    next.className = "nextFile";
    const choices = [],
      boxes = [];
    const stats = (items) => {
      const node = element("span", "", "totals");
      node.append(
        element("span", "+" + items.reduce((n, f) => n + f.add, 0), "pluses"),
        element("span", "−" + items.reduce((n, f) => n + f.del, 0), "minuses"),
      );
      return node;
    };
    const headline = $("reviewHead");
    const hosted = !!detailsRequest;
    const location = hosted ? new URL(label) : null;
    const gitlab = location?.hostname === "gitlab.com";
    const provider =
      {
        "github.com": "GitHub pull request",
        "gitlab.com": "GitLab merge request",
        "codeberg.org": "Codeberg pull request",
        "bitbucket.org": "Bitbucket pull request",
      }[location?.hostname] ||
      (localCommit ? "Unpushed commit" : "Local patch");
    const parts = hosted ? location.pathname.slice(1).split("/") : [];
    const project = hosted ? parts.slice(0, gitlab ? -3 : -2).join("/") : label;
    const ref = hosted ? (gitlab ? "!" : "#") + parts.at(-1) : "";
    const meta = element("div", "", "changeSource");
    meta.append(element("small", provider));
    const title = element("span", localCommit?.entry.subject || project);
    if (localCommit)
      meta.append(element("b", localCommit.entry.id.slice(0, 8)));
    title.dir = "auto";
    const details = button("", () => {
      const body = modal("Review details", "details", "git-pull-request");
      const full = element("h3", title.textContent);
      full.dir = "auto";
      body.append(full);
      if (localCommit) {
        const { entry, tracking } = localCommit;
        body.append(
          element(
            "p",
            entry.author +
              " · " +
              entry.date +
              " · ahead of " +
              tracking.upstream,
          ),
          element("code", entry.id),
        );
      }
      if (hosted) body.append(meta.querySelector("a").cloneNode(true));
      body.append(
        element("p", "Current file"),
        element("code", paths[active].path),
      );
      body.scrollTop = 0;
    });
    details.className = "changeTitle";
    details.setAttribute("aria-haspopup", "dialog");
    details.append(title, glyph("caret-right", 15));
    if (hosted) {
      const link = element("a", "");
      link.title = label;
      link.href = label;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const repo = element("span", project);
      repo.hidden = true;
      link.append(repo, element("b", ref), glyph("arrow-square-out", 13));
      meta.append(link);
      detailsRequest.then((details) => {
        const value = details?.title;
        const sha = gitlab
          ? details?.sha
          : (details?.head?.sha ?? details?.sha);
        if (
          typeof sha === "string" &&
          /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)
        ) {
          head = sha;
          if (headline.contains(title)) refreshReview?.();
        }
        if (typeof value === "string" && value.trim()) {
          title.textContent = value;
          repo.hidden = false;
        }
      });
    }
    const exit = button("Close review", () => {
      sourceView();
      if (!file) openDefaultFile();
      render(true);
      if (mode === "notesBtn") showNotes();
      else if (mode === "gitBtn" && localCommit)
        commits(true, "", localCommit.tracking);
      else if (mode === "gitBtn") showGit();
    });
    exit.className = "closeReview";
    exit.setAttribute("aria-label", "Close review");
    exit.replaceChildren(glyph("x", 18));
    headline.replaceChildren(
      glyph("git-pull-request", 23),
      meta,
      details,
      stats(paths),
      exit,
    );
    const summary = element("div", "", "progressLabel");
    summary.append(count, next);
    if (localCommit && data.hidden)
      list.append(element("p", hiddenMessage(data.hidden)));
    list.append(summary, meter, filterFiles);
    function persist() {
      count.textContent = checked.size + " of " + paths.length + " reviewed";
      meter.value = checked.size;
      next.disabled = checked.size === paths.length;
      if (next.disabled)
        next.lastChild.textContent =
          localCommit && data.hidden
            ? "Visible files reviewed"
            : "All reviewed";
      else next.lastChild.textContent = "Next unreviewed";
      if (fingerprint) write(key, { checked: [...checked], active });
    }
    filterFiles.oninput = () => {
      for (const [i, choice] of choices.entries())
        choice.parentNode.hidden = !paths[i].path
          .toLowerCase()
          .includes(filterFiles.value.toLowerCase());
    };
    const aside = $("reviewAside");
    function discussion() {
      const currentNotes = notes.filter(belongs);
      const heading = element("div", "", "section");
      heading.append(
        element("h2", "Review notes"),
        element("span", String(currentNotes.length)),
      );
      aside.replaceChildren(heading);
      if (notes.some((note) => note.patch === label && !belongs(note))) {
        aside.append(
          element(
            "p",
            "Notes for earlier versions are still available in Notes.",
          ),
        );
      }
      if (!currentNotes.length)
        aside.append(
          element(
            "p",
            "Select a line number in the diff to leave a private note.",
          ),
        );
      for (const note of currentNotes) {
        const node = button("", () => {
          const i = paths.findIndex((f) => f.path === note.path);
          if (i >= 0) choices[i].click();
          editNote(note);
        });
        node.className = "reviewNote";
        node.append(
          element(
            "small",
            (note.resolved
              ? "Resolved · "
              : fixLabel(note)
                ? fixLabel(note) + " · "
                : "") +
              base(note.path) +
              " " +
              (note.removed ? "−" : "+") +
              note.line,
          ),
          element("span", note.text),
        );
        aside.append(node);
      }
      if (currentNotes.length) {
        const download = button("Export review", () =>
          downloadNotes(currentNotes),
        );
        download.prepend(glyph("export", 16));
        aside.append(download);
      }
      if (
        hosted &&
        !document.body.hasAttribute("data-shared") &&
        /^https:\/\/(github\.com|gitlab\.com)\/[a-z0-9_.\/-]+$/i.test(label)
      ) {
        aside.append(
          button("Review in terminal", () =>
            terminalActions(
              label,
              !!head && currentNotes.some((n) => !n.resolved),
            ),
          ),
        );
      }
    }
    const show = (i) => {
      panels();
      message("");
      active = i;
      persist();
      document.body.classList.add("reviewing");
      $("outlineBtn").title = "Toggle review notes";
      $("outlineBtn").setAttribute("aria-label", "Toggle review notes");
      $("preview").hidden = headline.hidden = aside.hidden = false;
      viewer.hidden = $("bar").hidden = true;
      drawMap();
      results.querySelector("[aria-current]")?.removeAttribute("aria-current");
      choices[i].setAttribute("aria-current", "page");
      if (!mobile.matches) choices[i].scrollIntoView({ block: "nearest" });
      const path = paths[i].path;
      const existing = (line, removed) =>
        notes.find(
          (n) =>
            belongs(n) &&
            n.path === path &&
            n.line === line &&
            !!n.removed === removed,
        );
      const annotate = (line, context, removed = false) =>
        editNote(
          existing(line, removed) || {
            path,
            line,
            text: "",
            patch: label,
            fingerprint: digest,
            head,
            removed,
          },
          context,
        );
      const markNotes = () => {
        for (const node of $("preview").querySelectorAll("[data-diff-line]")) {
          const note = existing(
            +node.dataset.diffLine,
            node.hasAttribute("data-removed"),
          );
          node.classList.toggle("annotated", !!note && !note.resolved);
          node.title = note?.text || node.getAttribute("aria-label");
        }
      };
      refreshReview = () => {
        discussion();
        markNotes();
      };
      discussion();
      window.renderDiff(
        $("preview"),
        patches[i],
        path,
        annotate,
        "Add review note on line ",
        (line, context) => annotate(line, context, true),
        markNotes,
      );
      const done = button("", () => boxes[i].click());
      done.className = "markFile";
      const sync = () => {
        done.replaceChildren(
          glyph(checked.has(i) ? "check" : "check-square", 16),
          checked.has(i) ? "Reviewed" : "Mark reviewed",
        );
        done.setAttribute("aria-pressed", checked.has(i));
      };
      boxes[i].onchange = () => {
        if (boxes[i].checked) checked.add(i);
        else checked.delete(i);
        sync();
        persist();
      };
      sync();
      $("preview").querySelector(".ld-tools").append(done);
    };
    for (const [i, part] of paths.entries()) {
      const row = element("div", "", "patch-row");
      const viewed = element("input", "");
      viewed.type = "checkbox";
      viewed.checked = checked.has(i);
      viewed.setAttribute("aria-label", "Mark reviewed " + part.path);
      viewed.onchange = () => {
        if (viewed.checked) checked.add(i);
        else checked.delete(i);
        persist();
      };
      const choice = button("", () => show(i));
      choice.title = part.path;
      const fileName = base(part.path);
      const pathLabel = element("span", "", "changedPath");
      pathLabel.append(element("span", fileName));
      if (fileName !== part.path)
        pathLabel.append(
          element("small", part.path.slice(0, -fileName.length)),
        );
      choice.setAttribute("aria-label", part.path);
      choice.append(pathLabel, stats([part]));
      boxes.push(viewed);
      choices.push(choice);
      row.append(viewed, choice);
      list.append(row);
    }
    const contents = Array.from(list.childNodes);
    returnToPatch = () => results.replaceChildren(...contents);
    returnToPatch();
    show(active < paths.length ? active : 0);
    return true;
  } catch (e) {
    notify(e.message);
  } finally {
    finish();
  }
}
async function readReview(response, limitMiB) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "",
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > limitMiB * 1048576) {
      await reader.cancel();
      throw Error("Response exceeds " + limitMiB + " MiB");
    }
    text += decoder.decode(value, { stream: true });
  }
}
$("linkBtn").onclick = () => {
  const body = modal("Open a review", "review", "git-pull-request");
  const link = element("input", "");
  link.type = "url";
  link.enterKeyHint = "go";
  link.autocomplete = "off";
  link.placeholder = "Paste a PR or MR link";
  link.setAttribute("aria-label", "Review URL");
  link.required = true;
  link.maxLength = 1024;
  const help = element(
    "p",
    "Public links from GitHub, GitLab, Codeberg or Bitbucket open without credentials.",
  );
  const error = element("p", "");
  error.setAttribute("role", "alert");
  const submit = element("button", "Open diff", "action");
  const commands = element("div", "", "reviewCommands");
  const details = commandHelp(
    "Private repository?",
    element(
      "p",
      "Paste a review link above, then run the matching command with gh or glab signed in. Other local users can read the title and patch.",
    ),
    commands,
  );
  details.hidden = document.body.hasAttribute("data-shared");
  link.oninput = () => {
    if (details.hidden) return;
    // Only interpolate simple forge paths. Drop query strings, fragments and credentials.
    const url = reviewLink(link.value);
    const pr = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(
      url,
    );
    const mr =
      /^https:\/\/gitlab\.com\/(?:[\w.-]+\/){2,}-\/merge_requests\/[1-9]\d*$/.test(
        url,
      );
    commands.replaceChildren();
    if (!mr)
      commands.append(
        commandSnippet("GitHub", "lumen . --pr=" + (pr ? url : "GITHUB_URL")),
      );
    if (!pr)
      commands.append(
        commandSnippet("GitLab", "lumen . --mr=" + (mr ? url : "GITLAB_URL")),
      );
  };
  link.oninput();
  submit.append(glyph("arrow-right", 16));
  const label = element("label", "Review URL", "reviewURL");
  label.append(link);
  body.append(label, error, help, details, dialogActions(submit));
  link.focus();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  $("dialog").addEventListener("close", cancel, { once: true });
  $("form").onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = link.readOnly = true;
    submit.setAttribute("aria-busy", "true");
    error.textContent = "";
    try {
      await openReviewURL(link.value, abort.signal, () => {
        $("dialog").removeEventListener("close", cancel);
        $("dialog").close();
      });
    } catch (e) {
      if (!abort.signal.aborted)
        error.textContent =
          e.name === "TimeoutError"
            ? "Request timed out. Try again."
            : e.message;
    } finally {
      submit.disabled = link.readOnly = false;
      submit.removeAttribute("aria-busy");
    }
  };
};

function reviewLink(value) {
  return value
    .trim()
    .split(/[?#]/, 1)[0]
    .replace(/\/$/, "")
    .replace(
      /(\/(?:pull|merge_requests)\/[1-9]\d*)\/(?:files|commits|diffs)$/,
      "$1",
    );
}
async function openReviewURL(value, signal, onReady) {
  const url = reviewLink(value);
  const selected = request,
    startMode = mode;
  const check = await localAPI("/api/review-url?url=" + encode(url), {
    signal,
  });
  if (!check.ok)
    throw Error(
      "Use a GitHub, GitLab.com, Codeberg or Bitbucket Cloud review link.",
    );
  const target = await check.text();
  const timeout = AbortSignal.timeout(15000);
  const options = {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
  const readDetails = () =>
    fetch(target.replace(/(?:\/raw_diffs|\.diff|\/diff)$/, ""), {
      ...options,
      headers: { Accept: "application/json" },
    })
      .then(async (response) =>
        response.ok ? JSON.parse(await readReview(response, 1)) : null,
      )
      .catch(() => null);
  let details = readDetails();
  const hosted =
    target.startsWith("https://api.github.com/") ||
    target.startsWith("https://gitlab.com/");
  const before = hosted ? await details : null;
  let patch = target;
  // Bitbucket's PR diff route redirects. Use the exact same-repository API
  // link from the metadata instead of allowing arbitrary redirects.
  if (target.startsWith("https://api.bitbucket.org/")) {
    const href = (await details)?.links?.diff?.href;
    const prefix =
      target.slice(0, target.lastIndexOf("/pullrequests/")) + "/diff/";
    if (
      typeof href !== "string" ||
      !href.startsWith(prefix) ||
      !new URL(href).href.startsWith(prefix)
    ) {
      throw Error("Bitbucket diff unavailable. Check public access.");
    }
    patch = href;
  }
  const response = await fetch(patch, {
    ...options,
    headers: target.startsWith("https://api.github.com/")
      ? { Accept: "application/vnd.github.diff" }
      : {},
  });
  if (!response.ok)
    throw Error("Diff unavailable. Check access or use a local patch.");
  const text = await readReview(response, 4);
  if (!text.startsWith("diff --git "))
    throw Error("No unified diff available for this review.");
  // Only bind notes to a revision that brackets the entire patch download.
  const head = before?.head?.sha ?? before?.sha;
  if (head) {
    const after = await readDetails();
    const latest = after?.head?.sha ?? after?.sha;
    if (!latest || (before.diff_refs && before.diff_refs.head_sha !== head)) {
      details = Promise.resolve({ title: before.title });
    } else if (
      latest !== head ||
      before.base?.sha !== after.base?.sha ||
      before.diff_refs?.base_sha !== after.diff_refs?.base_sha ||
      before.diff_refs?.head_sha !== after.diff_refs?.head_sha
    )
      throw Error("Review changed during download. Open the review again.");
  }
  if (signal?.aborted || selected !== request || startMode !== mode)
    return false;
  onReady?.();
  if (mode !== "gitBtn") await side("gitBtn", true);
  return !!(await openPatch(url, () => text, details));
}
