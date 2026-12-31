// Keep user regexes in a disposable worker. Even a single pathological
// expression must be interruptible without blocking navigation or scrolling.
window.workspaceSearch = function (container, paths, openFile) {
  async function scan({
    data: {
      files,
      base,
      projectHeaders,
      query,
      include,
      exclude,
      regex,
      sensitive,
    },
  }) {
    function escape(value) {
      return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    function glob(value) {
      if (!value.trim()) return null;
      const patterns = value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          s = s.replace(/\/+$/, "");
          const prefix = s.includes("/") ? "" : "(?:.*/)?";
          const source = s
            .split(/(\*\*\/|\*\*|\*|\?)/)
            .map((part) => {
              if (part === "**/") return "(?:.*/)?";
              if (part === "**") return ".*";
              if (part === "*") return "[^/]*";
              if (part === "?") return "[^/]";
              return escape(part);
            })
            .join("");
          return prefix + source + (/[?*]/.test(s) ? "" : "(?:/.*)?");
        });
      return new RegExp("^(?:" + patterns.join("|") + ")$");
    }
    let expression;
    try {
      expression = new RegExp(
        regex ? query : escape(query),
        sensitive ? "" : "i",
      );
    } catch {
      postMessage({ done: true, message: "Invalid regular expression" });
      return;
    }
    const allow = glob(include),
      deny = glob(exclude);
    let index = 0,
      requested = 0,
      examined = 0,
      found = 0,
      skipped = 0,
      bytes = 0,
      stopped = "";
    function progress(done = false, hits = []) {
      const label = found === 1 ? "match" : "matches";
      const note = skipped ? " · " + skipped + " skipped" : "";
      const message =
        (done && stopped && !found
          ? "Incomplete search"
          : found + " " + label) +
        " · " +
        examined +
        (examined === 1 ? " file" : " files") +
        note +
        (done ? stopped : "…");
      postMessage({ done, hits, message });
    }
    async function run() {
      while (index < files.length && !stopped) {
        const path = files[index++];
        if ((allow && !allow.test(path)) || deny?.test(path)) continue;
        if (requested++ >= 2000) {
          stopped = " · file limit";
          return;
        }
        const hits = [];
        try {
          const response = await fetch(
            base + "/api/search-file?path=" + encodeURIComponent(path),
            { headers: projectHeaders },
          );
          const size = Number(
            response.headers.get("Content-Length") ?? Infinity,
          );
          if (!response.ok || size > 2 * 1024 * 1024) {
            response.body?.cancel();
            skipped++;
            continue;
          }
          if (bytes + size > 48 * 1024 * 1024) {
            response.body?.cancel();
            stopped = " · size limit";
            return;
          }
          bytes += size;
          const text = await response.text();
          if (found >= 200) return;
          examined++;
          let line = 0;
          for (let start = 0; start < text.length;) {
            const nl = text.indexOf("\n", start);
            const end = nl < 0 ? text.length : nl;
            const source = text.slice(
              start,
              text[end - 1] === "\r" ? end - 1 : end,
            );
            line++;
            const match = expression.exec(source);
            if (match) {
              const offset = Math.max(0, match.index - 28);
              hits.push({
                path,
                line,
                snippet: source.slice(offset, offset + 120).trim(),
              });
              if (++found >= 200) {
                stopped = " · result limit";
                break;
              }
            }
            if (nl < 0) break;
            start = nl + 1;
          }
        } catch {
          skipped++;
        }
        if (hits.length || examined % 25 === 0) progress(false, hits);
      }
    }
    if (!regex && (sensitive || /^[\x00-\x7f]+$/.test(query))) {
      let batch = [];
      async function submit() {
        while (batch.length && !stopped) {
          const response = await fetch(base + "/api/search", {
            method: "POST",
            headers: { ...projectHeaders, "Content-Type": "application/json" },
            body: JSON.stringify({
              paths: batch,
              query,
              sensitive,
              limit: 200 - found,
              budget: 48 * 1024 * 1024 - bytes,
            }),
          });
          if (!response.ok) throw Error("Search unavailable");
          const data = await response.json();
          const count = data.examined + data.skipped;
          if (!count) throw Error("Empty batch");
          batch.splice(0, count);
          skipped += data.skipped;
          examined += data.examined;
          found += data.hits.length;
          bytes += data.bytes;
          if (found >= 200) stopped = " · result limit";
          if (bytes >= 48 * 1024 * 1024) stopped = " · size limit";
          progress(false, data.hits);
        }
      }
      try {
        for (const path of files) {
          if (stopped) break;
          if ((allow && !allow.test(path)) || deny?.test(path)) continue;
          batch.push(path);
          if (batch.length === 32) await submit();
        }
        await submit();
      } catch {
        stopped = " · search incomplete";
      }
    } else await Promise.all([run(), run(), run()]);
    progress(true);
  }

  container.innerHTML = `
    <form autocomplete="off" class="workspaceForm">
      <input id="workspaceQuery" enterkeyhint="search" type="search" aria-label="Search workspace" placeholder="Search workspace" maxlength="256" />
      <div class="searchOptions">
        <label><input id="workspaceCase" type="checkbox" /> Match case</label>
        <label><input id="workspaceRegex" type="checkbox" /> Regex</label>
      </div>
      <label>Include files<input id="workspaceInclude" placeholder="*.js, src/**" maxlength="256" /></label>
      <label>Exclude files<input id="workspaceExclude" placeholder="test/**" maxlength="256" /></label>
      <output id="workspaceStatus" aria-live="polite"></output>
    </form><div class="workspaceHits"></div>`;
  const form = container.querySelector("form");
  const list = container.lastElementChild;
  const [query, sensitive, regex, include, exclude, status] = form.elements;
  let timer, worker;
  function cancel() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }
  function search() {
    cancel();
    list.replaceChildren();
    status.value = "";
    if (!query.value) return;
    status.value = "Searching…";
    const url = URL.createObjectURL(
      new Blob(["onmessage=" + scan.toString()], { type: "text/javascript" }),
    );
    try {
      worker = new Worker(url);
    } catch {
      status.value = "Search worker unavailable";
      return;
    } finally {
      URL.revokeObjectURL(url);
    }
    worker.onmessage = ({ data, target }) => {
      if (target !== worker) return;
      status.value = data.message;
      for (const { path, line, snippet } of data.hits ?? []) {
        const button = document.createElement("button");
        button.type = "button";
        button.title = path + ":" + line + "  " + snippet;
        const preview = element("small", snippet);
        if (!regex.checked) {
          const term = query.value;
          const start = sensitive.checked
            ? snippet.indexOf(term)
            : snippet.toLowerCase().indexOf(term.toLowerCase());
          if (start >= 0) {
            const end = start + term.length;
            preview.replaceChildren(
              snippet.slice(0, start),
              element("mark", snippet.slice(start, end)),
              snippet.slice(end),
            );
          }
        }
        button.append(element("span", path + ":" + line), preview);
        button.onclick = () => openFile(path, line, true);
        list.append(button);
      }
      if (data.done) cancel();
    };
    worker.onerror = ({ target }) => {
      if (target !== worker) return;
      cancel();
      status.value = "Search failed";
    };
    timer = setTimeout(() => {
      cancel();
      status.value = "Search timed out · narrow your filters";
    }, 15000);
    worker.postMessage({
      files: paths,
      base: location.origin,
      projectHeaders: projectHeader,
      query: query.value,
      include: include.value,
      exclude: exclude.value,
      regex: regex.checked,
      sensitive: sensitive.checked,
    });
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    search();
  };
  form.oninput = (e) => {
    cancel();
    if (e.isComposing) return;
    list.replaceChildren();
    status.value = "";
    timer = setTimeout(search, 300);
  };
  form.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter") {
      e.preventDefault();
      search();
    }
  };
  query.focus();
  return cancel;
};
