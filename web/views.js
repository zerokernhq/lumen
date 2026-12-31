(() => {
  function kind(path) {
    if (/\.(mdx?|markdown|mdown)$/i.test(path)) return "Markdown";
    if (/\.[ct]sv$/i.test(path)) return "Table";
    if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(path)) return "Image";
    return "";
  }

  function fence(line) {
    return /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
  }

  function fenceEnd(lines, start, marker) {
    for (let i = start + 1; i < lines.length; i++) {
      const close = fence(lines[i]);
      if (
        close &&
        close[0] === marker[0] &&
        close.length >= marker.length &&
        close === lines[i].trim()
      )
        return i;
    }
    return lines.length;
  }

  function bodyStart(lines) {
    const marker = lines[0]?.replace(/^\ufeff/, "");
    if (marker !== "---" && marker !== "+++") return 0;
    const close = lines.indexOf(marker, 1);
    return close + 1;
  }

  function headings(lines) {
    const result = [];
    for (let line = bodyStart(lines); line < lines.length; line++) {
      const text = lines[line];
      const marker = fence(text);
      if (marker) {
        line = fenceEnd(lines, line, marker);
        continue;
      }
      if (!text.trim() || /^(?: {4}|\t)/.test(text)) continue;
      const match = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(text);
      if (match) {
        result.push({
          line,
          level: match[1].length,
          name: match[2]
            .trim()
            .replace(/[ \t]#+$/, "")
            .trimEnd(),
        });
      } else if (
        /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[line + 1]) &&
        !/^ {0,3}(?:[*+>-] |---)/.test(text)
      ) {
        result.push({
          line,
          level: lines[line + 1].includes("=") ? 1 : 2,
          name: text.trim(),
        });
        line++;
      }
    }
    return result;
  }

  function foldRanges(lines, path) {
    const ranges = new Map();
    const stack = [];
    if (kind(path) === "Markdown") {
      for (const h of headings(lines)) {
        while (stack.length && stack.at(-1).level >= h.level) {
          const start = stack.pop().line;
          if (h.line > start + 1) ranges.set(start, h.line - 1);
        }
        stack.push(h);
      }
      for (const h of stack)
        if (h.line + 1 < lines.length) ranges.set(h.line, lines.length - 1);
      return ranges;
    }
    const python = /\.pyi?$/i.test(path);
    if (
      !python &&
      !/\.(blood|blade|go|[cm]?[jt]sx?|css|scss|java|rs|swift|kt|dart|c|h|cpp|cc|hpp|cs|php|jsonc?|zig|vue|svelte)$/i.test(
        path,
      )
    )
      return ranges;
    let quote = "",
      last = -1;
    for (let line = 0; line < lines.length; line++) {
      const source = lines[line];
      if (python && !quote && /\S/.test(source) && !/^\s*#/.test(source)) {
        const indent = source.search(/\S/);
        while (stack.length && stack.at(-1).indent >= indent) {
          const start = stack.pop().line;
          if (last > start) ranges.set(start, last);
        }
      }
      let end = "";
      for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quote) {
          if (ch === "\\" && quote !== "*/") i++;
          else if (source.startsWith(quote, i)) {
            i += quote.length - 1;
            quote = "";
          }
          continue;
        }
        if (python ? ch === "#" : source.startsWith("//", i)) break;
        if (!python && source.startsWith("/*", i)) {
          quote = "*/";
          i++;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === "\x60") {
          quote =
            python && source.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
          i += quote.length - 1;
        } else if (!python) {
          if (ch === "{" || ch === "[") {
            if (stack.length > 4096) return ranges;
            stack.push({ line, ch });
          } else if (
            stack.length &&
            ((ch === "}" && stack.at(-1).ch === "{") ||
              (ch === "]" && stack.at(-1).ch === "["))
          ) {
            const start = stack.pop().line;
            if (line > start) ranges.set(start, line);
          }
        }
        if (python && ch !== " " && ch !== "\t") end = ch;
      }
      if (quote === "'" || quote === '"') quote = "";
      if (python) {
        if (end === ":") stack.push({ line, indent: source.search(/\S/) });
        if (source.trim() && !/^\s*#/.test(source)) last = line;
      }
    }
    if (python)
      while (stack.length) {
        const start = stack.pop().line;
        if (last > start) ranges.set(start, last);
      }
    return ranges;
  }

  function node(tag, text, line) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (line !== undefined) el.dataset.line = line;
    return el;
  }

  function delimiter(text, path) {
    const counts = new Map([
      [path.toLowerCase().endsWith(".tsv") ? "\t" : ",", 0],
      [",", 0],
      ["\t", 0],
      [";", 0],
      ["|", 0],
    ]);
    let quoted = false;
    for (const ch of text) {
      if (ch === '"') quoted = !quoted;
      if (quoted) continue;
      if (ch === "\n" || ch === "\r") break;
      if (counts.has(ch)) counts.set(ch, counts.get(ch) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
  }

  function tableView(text, path) {
    const root = node("div");
    root.className = "lv-data";
    const table = node("table");
    root.append(table);
    const records = [];
    let fields = [],
      field = "",
      line = 0,
      start = 0,
      quoted = false,
      width = 0;
    const limit = 1_000_000;
    const source = text
      .slice(0, limit)
      .replace(/^\ufeff/, "")
      .replace(/\r\n?/g, "\n");
    const separator = delimiter(source, path);
    let i = 0;
    for (; i < source.length; i++) {
      const ch = source[i];
      if (quoted) {
        if (ch === '"') {
          if (source[i + 1] === '"') {
            field += ch;
            i++;
          } else quoted = false;
        } else {
          field += ch;
          if (ch === "\n") line++;
        }
      } else if (ch === '"' && !field) quoted = true;
      else if (ch === separator || ch === "\n") {
        fields.push(field);
        field = "";
        if (fields.length > 256)
          throw Error("Table exceeds 256 columns. Open source to inspect it.");
        if (ch === "\n") {
          records.push({ start, fields });
          start = ++line;
          width = Math.max(width, fields.length);
          fields = [];
          if (records.length >= 1000 || width * records.length >= 20000) {
            i++;
            break;
          }
        }
      } else field += ch;
    }
    let truncated = i < source.length || text.length > limit;
    if (!truncated && source && !source.endsWith("\n")) {
      fields.push(field);
      if (fields.length > 256)
        throw Error("Table exceeds 256 columns. Open source to inspect it.");
      records.push({ start, fields });
      width = Math.max(width, fields.length);
    }
    // A wide final row also increases the number of padded cells in earlier rows.
    if (width * records.length > 20000) {
      records.length = Math.floor(20000 / width);
      width = Math.max(...records.map((r) => r.fields.length));
      truncated = true;
    }
    if (!records.length)
      return node(
        "p",
        truncated
          ? "Row too large for preview. Open source to inspect it."
          : "Empty table",
      );
    for (const [index, record] of records.entries()) {
      const tr = node("tr", undefined, record.start);
      const gutter = node("th", record.start + 1);
      gutter.scope = "row";
      tr.append(gutter);
      for (let col = 0; col < width; col++) {
        const cell = node(index ? "td" : "th", record.fields[col] ?? "");
        if (col >= record.fields.length) cell.className = "lv-missing";
        tr.append(cell);
      }
      table.append(tr);
    }
    if (truncated)
      root.append(
        node(
          "p",
          "Showing the first " +
            records.length +
            " rows. Open source for the full file.",
        ),
      );
    return root;
  }
  let diagrams;
  const mounted = new Map();
  function dispose() {
    diagrams?.disconnect();
    for (const diagram of mounted.values()) diagram.destroy();
    mounted.clear();
  }
  function diagram(pre, source) {
    diagrams ??= new IntersectionObserver(
      async (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue;
          diagrams.unobserve(target);
          const code = target.querySelector("code");
          const figure = node("div");
          figure.className = "lv-diagram";
          try {
            const { mount } = await import("/pele.js");
            if (!target.isConnected || mounted.has(target)) continue;
            target.append(figure);
            const drawing = mount(figure, code.textContent, {
              links: false,
              images: false,
              limit: 16384,
              maxEdges: 250,
              outputLimit: 524288,
              onError: () => {
                code.hidden = false;
                figure.hidden = true;
              },
            });
            if (!drawing.result) {
              drawing.destroy();
              figure.remove();
              continue;
            }
            code.hidden = true;
            mounted.set(target, drawing);
          } catch {
            figure.remove();
            code.hidden = false;
          }
        }
      },
      { rootMargin: "160px" },
    );
    if (source.length <= 16384) diagrams.observe(pre);
  }
  function markdown(text) {
    const article = node("article");
    article.className = "lv-article";
    const lines = text.slice(0, 1_000_000).split(/\r?\n/, 10001);
    const clipped = text.length > 1_000_000 || lines.length > 10000;
    const titles = new Map(headings(lines).map((h) => [h.line, h]));
    const lists = [];
    let budget = 20000,
      paragraph;
    function inline(parent, body) {
      let last = 0;
      for (const token of body.matchAll(
        /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|~~([^~]+)~~|\*(?!\s)([^*]+)(?<!\s)\*|(?<!!)\[([^\[\]]{1,512})\]\((https?:\/\/[^\s()]{1,2048})\)/gi,
      )) {
        if (--budget < 0) break;
        parent.append(body.slice(last, token.index));
        if (token[5]) {
          try {
            const url = new URL(token[6]);
            const link = node("a", token[5]);
            link.href = url.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            parent.append(link);
          } catch {
            parent.append(token[0]);
          }
        } else {
          const tag = token[1]
            ? "code"
            : token[2]
              ? "strong"
              : token[3]
                ? "del"
                : "em";
          parent.append(
            node(tag, token[1] || token[2] || token[3] || token[4]),
          );
        }
        last = token.index + token[0].length;
      }
      parent.append(body.slice(last));
    }
    function cells(row) {
      return row
        .trim()
        .replace(/^\||\|$/g, "")
        .split(/(?<!\\)\|/, 257)
        .map((cell) => cell.trim().replace(/\\\|/g, "|"));
    }
    let i = bodyStart(lines);
    for (; i < lines.length && budget > 0; i++) {
      const row = lines[i];
      const heading = titles.get(i);
      const marker = fence(row);
      const item = /^\s*([-+*]|\d+\.)\s+(.+)$/.exec(row);
      if (!item) lists.length = 0;
      budget--;
      if (heading) {
        const title = node("h" + heading.level, undefined, i);
        inline(title, heading.name);
        article.append(title);
        if (!row.trimStart().startsWith("#")) i++;
      } else if (marker) {
        const end = fenceEnd(lines, i, marker);
        const pre = node("pre", undefined, i);
        const code = node("code", lines.slice(i + 1, end).join("\n"));
        const copy = node("button", "Copy");
        copy.type = "button";
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(code.textContent);
            copy.textContent = "Copied";
          } catch {
            copy.textContent = "Copy failed";
          }
          setTimeout(() => (copy.textContent = "Copy"), 1600);
        };
        pre.append(copy, code);
        if (row.trim().slice(marker.length).trim().toLowerCase() === "mermaid")
          diagram(pre, code.textContent);
        article.append(pre);
        i = end;
      } else if (item) {
        const tag = item[1].endsWith(".") ? "ol" : "ul";
        const indent = Math.min(row.search(/\S/), 32);
        while (lists.length && lists.at(-1).indent > indent) lists.pop();
        if (
          lists.at(-1)?.indent === indent &&
          lists.at(-1).list.localName !== tag
        )
          lists.pop();
        if (lists.at(-1)?.indent !== indent) {
          const list = node(tag);
          if (tag === "ol") list.start = parseInt(item[1], 10);
          const parent = lists.at(-1)?.list.lastElementChild || article;
          parent.append(list);
          lists.push({ indent, list });
        }
        const { list } = lists.at(-1);
        const li = node("li", undefined, i);
        const task = /^\[([ xX])\] /.exec(item[2]);
        if (task) {
          const check = node("input");
          check.type = "checkbox";
          check.checked = task[1] !== " ";
          check.disabled = true;
          li.append(check);
        }
        inline(li, item[2].slice(task ? 4 : 0));
        list.append(li);
      } else if (
        row.includes("|") &&
        lines[i + 1]?.includes("|") &&
        cells(lines[i + 1]).every((cell) => /^:?-+:?$/.test(cell))
      ) {
        const wrap = node("div");
        wrap.className = "lv-table";
        const table = node("table");
        const first = i;
        do {
          const tr = node("tr", undefined, i);
          for (const part of cells(lines[i])) {
            if (--budget <= 0) break;
            const cell = node(i === first ? "th" : "td");
            inline(cell, part);
            tr.append(cell);
          }
          table.append(tr);
          if (i === first) i++;
          i++;
        } while (lines[i]?.includes("|") && budget > 0);
        i--;
        wrap.append(table);
        article.append(wrap);
      } else if (/^\s*>/.test(row)) {
        const quote = node("blockquote", undefined, i);
        inline(quote, row.replace(/^\s*> ?/, ""));
        article.append(quote);
      } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(row))
        article.append(node("hr"));
      else if (row.trim()) {
        if (!paragraph) {
          paragraph = node("p", undefined, i);
          article.append(paragraph);
        } else paragraph.append(" ");
        inline(paragraph, row);
        continue;
      }
      paragraph = null;
    }
    if (clipped || budget <= 0)
      article.append(
        node("p", "Preview limit reached. Open source for the full document."),
      );
    return article;
  }

  function imageView(path) {
    const root = node("div"),
      toolbar = node("div"),
      stage = node("div"),
      image = node("img");
    root.className = "lv-image";
    toolbar.className = "lv-tools";
    stage.className = "lv-stage";
    stage.tabIndex = 0;
    image.alt = path;
    image.draggable = false;
    image.decoding = "async";
    const size = node("span", "");
    let scale = 0,
      background = 0;
    function zoom(next) {
      const base = image.naturalWidth;
      if (!base) return;
      scale = next === 0 ? 0 : Math.min(32, Math.max(0.05, next));
      image.style.width = scale ? base * scale + "px" : "";
      image.style.maxWidth = scale ? "none" : "";
      image.style.maxHeight = scale ? "none" : "";
      size.textContent =
        base +
        " × " +
        image.naturalHeight +
        " · " +
        (scale ? Math.round(scale * 100) + "%" : "Fit");
    }
    const actions = {
      "-": () => zoom((scale || image.width / image.naturalWidth) / 1.25),
      "+": () => zoom((scale || image.width / image.naturalWidth) * 1.25),
      0: () => zoom(0),
      1: () => zoom(1),
      b: () => {
        stage.dataset.bg = background = (background + 1) % 3;
      },
      p: () => {
        image.style.imageRendering =
          image.style.imageRendering === "pixelated" ? "auto" : "pixelated";
      },
    };
    for (const [key, label, title] of [
      ["-", "−", "Zoom out"],
      ["+", "+", "Zoom in"],
      ["0", "Fit", "Fit to window"],
      ["1", "1:1", "Actual size"],
      ["b", "Matte", "Cycle background"],
      ["p", "Pixels", "Toggle pixelated rendering"],
    ]) {
      const control = node("button", label);
      control.type = "button";
      control.title = title + " (" + key + ")";
      control.setAttribute("aria-label", title);
      control.onclick = actions[key];
      toolbar.append(control);
    }
    root.onkeydown = (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = e.key === "=" ? "+" : e.key.toLowerCase();
      if (Object.hasOwn(actions, key)) {
        e.preventDefault();
        e.stopPropagation();
        actions[key]();
      }
    };
    stage.onpointerdown = (e) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      stage.setPointerCapture(e.pointerId);
      const left = stage.scrollLeft + e.clientX,
        top = stage.scrollTop + e.clientY;
      stage.onpointermove = (event) =>
        stage.scrollTo(left - event.clientX, top - event.clientY);
    };
    stage.onlostpointercapture = () => (stage.onpointermove = null);
    stage.onwheel = (e) => {
      if (e.ctrlKey || e.metaKey || !image.naturalWidth) return;
      e.preventDefault();
      actions[e.deltaY > 0 ? "-" : "+"]();
    };
    image.onload = () => {
      if (Math.max(image.naturalWidth, image.naturalHeight) <= 64)
        image.style.imageRendering = "pixelated";
      zoom(0);
    };
    image.onerror = () =>
      root.replaceChildren(node("p", "Image unavailable or unsupported"));
    const folder = new URLSearchParams(location.search).get("project");
    const url = "/api/image?path=" + encodeURIComponent(path);
    if (
      typeof projectHeader !== "undefined" &&
      projectHeader["X-Lumen-Access"]
    ) {
      localAPI(url)
        .then((r) => {
          if (!r.ok) throw Error();
          return r.blob();
        })
        .then((blob) => {
          const asset = URL.createObjectURL(blob);
          const release = () => URL.revokeObjectURL(asset);
          image.addEventListener("load", release, { once: true });
          image.addEventListener("error", release, { once: true });
          image.src = asset;
        })
        .catch(() => image.onerror());
    } else
      image.src =
        "/api/image?path=" +
        encodeURIComponent(
          folder && folder !== "." ? folder + "/" + path : path,
        );
    toolbar.append(size);
    stage.append(image);
    root.append(toolbar, stage);
    return root;
  }

  function render(container, path, text) {
    let content;
    switch (kind(path)) {
      case "Markdown":
        content = markdown(text);
        break;
      case "Table":
        content = tableView(text, path);
        break;
      case "Image":
        content = imageView(path);
        break;
      default:
        throw Error("No preview for this file type");
    }
    container.replaceChildren(content);
    container.scrollTo(0, 0);
  }
  window.Views = { kind, render, headings, foldRanges, dispose };
})();
