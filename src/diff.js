(() => {
  const pageSize = 240;
  const matchLimit = 50000;
  const contextSize = 8;

  function parse(text) {
    // Record line counters at page boundaries so a seek never replays the diff.
    const hunks = [],
      pages = [];
    let count = 0;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
    function scan(
      { offset = 0, old = 0, next = 0, inHunk = false },
      limit,
      rows,
    ) {
      while (offset < text.length && limit-- > 0) {
        if (!rows && (count === 0 || (count + contextSize) % pageSize === 0))
          pages.push({ offset, old, next, inHunk });
        const nl = text.indexOf("\n", offset);
        const end = nl < 0 ? text.length : nl;
        const sign = text[offset];
        const line =
          rows || sign === "@" || sign === "d" ? text.slice(offset, end) : "";
        offset = end + 1;
        if (line.startsWith("diff --git ")) inHunk = false;
        const match = sign === "@" && header.exec(line);
        if (match) {
          inHunk = true;
          if (!rows) hunks.push(count);
          old = Number(match[1]);
          next = Number(match[2]);
          rows?.push({ kind: "hunk", text: line });
        } else if (inHunk && (sign === " " || sign === "+" || sign === "-")) {
          rows?.push({
            kind: sign === "+" ? "add" : sign === "-" ? "del" : "context",
            text: line.slice(1),
            old: sign === "+" ? 0 : old,
            next: sign === "-" ? 0 : next,
          });
          if (sign !== "+") old++;
          if (sign !== "-") next++;
        } else rows?.push({ kind: "meta", text: line });
        if (!rows) count++;
      }
    }
    scan({}, Infinity);
    // Full move and replacement matching needs the whole file. For dense
    // patches materialize only the visible rows and their note context.
    if (count <= matchLimit) {
      const rows = [];
      scan({}, count, rows);
      matchBlocks(rows);
      return {
        count,
        hunks,
        read: (page) => ({ rows, first: page * pageSize }),
      };
    }
    return {
      count,
      hunks,
      read(page) {
        const first = page ? contextSize : 0;
        const rows = [];
        scan(pages[page], first + pageSize + contextSize, rows);
        return { rows, first };
      },
    };
  }

  function matchBlocks(rows) {
    const blocks = new Map();
    for (let i = 0; i < rows.length;) {
      const kind = rows[i].kind;
      if (kind !== "del" && kind !== "add") {
        i++;
        continue;
      }
      const start = i;
      while (rows[i]?.kind === kind) i++;
      if (kind === "del") {
        for (let j = 0; start + j < i && rows[i + j]?.kind === "add"; j++) {
          rows[start + j].pair = i + j;
          rows[i + j].pair = start + j;
        }
      }
      // Only call a move when there is one unambiguous block on each side.
      let a = start,
        b = i - 1;
      while (a < b && !rows[a].text.trim()) a++;
      while (a < b && !rows[b].text.trim()) b--;
      if (a >= b) continue;
      const key = rows
        .slice(a, b + 1)
        .map((row) => row.text)
        .join("\n");
      if (key.length < 12) continue;
      const block = blocks.get(key) || {};
      block[kind] = block[kind] === undefined ? a : null;
      blocks.set(key, block);
    }
    for (const { add, del } of blocks.values()) {
      if (add == null || del == null) continue;
      rows[del].move = add;
      rows[add].move = del;
    }
  }

  function element(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = "ld-" + cls;
    return el;
  }

  function button(label, title, action) {
    const el = element("button", label);
    el.type = "button";
    el.title = title;
    el.setAttribute("aria-label", title);
    el.onclick = action;
    return el;
  }

  // Refine the middle of replacement pairs, skipping equal prefix and suffix.
  // Bound both per-line and per-page work for long lines and generated code.
  function highlight(code, before, after, added, budget) {
    const a = Array.from(before),
      b = Array.from(after);
    let start = 0,
      m = a.length,
      n = b.length;
    while (start < m && start < n && a[start] === b[start]) start++;
    while (m > start && n > start && a[m - 1] === b[n - 1]) {
      m--;
      n--;
    }
    const left = m - start,
      right = n - start;
    const size = (left + 1) * (right + 1);
    const own = added ? b : a;
    const end = added ? n : m;
    const changed = new Uint8Array(end);
    changed.fill(1, start);
    if (left && right && size <= 65536 && size <= budget.work) {
      budget.work -= size;
      const stride = right + 1;
      const lcs = new Uint16Array(size);
      for (let i = left - 1; i >= 0; i--)
        for (let j = right - 1; j >= 0; j--) {
          const k = i * stride + j;
          lcs[k] =
            a[start + i] === b[start + j]
              ? 1 + lcs[k + stride + 1]
              : Math.max(lcs[k + 1], lcs[k + stride]);
        }
      let i = 0,
        j = 0;
      while (i < left && j < right) {
        const k = i * stride + j;
        if (a[start + i] === b[start + j]) {
          changed[start + (added ? j : i)] = 0;
          i++;
          j++;
        } else if (lcs[k + stride] >= lcs[k + 1]) i++;
        else j++;
      }
    }
    let last = 0;
    while (last < own.length) {
      let pos = last + 1;
      while (pos < own.length && !!changed[pos] === !!changed[last]) pos++;
      const piece = own.slice(last, pos).join("");
      if (changed[last]) code.append(element("mark", piece));
      else code.append(piece);
      last = pos;
    }
  }

  window.renderDiff = function (
    container,
    text,
    path,
    openLine,
    action = "Open line ",
    removedLine = null,
    afterDraw = null,
  ) {
    const start = text.search(/^@@ -/m);
    const single = start >= 0 && text.indexOf("\ndiff --git ") < 0;
    const { count, hunks, read } = parse(single ? text.slice(start) : text);
    const bar = element("div", undefined, "tools");
    const label = element("span", path);
    label.title = path;
    const total = Math.ceil(count / pageSize);
    const field = element("input");
    field.setAttribute("aria-label", "Page number");
    field.inputMode = "numeric";
    field.enterKeyHint = "go";
    field.onfocus = () => field.select();
    field.onblur = () => (field.value = page + 1);
    field.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") field.blur();
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const value = Number(field.value);
      if (/^\d+$/.test(field.value) && value >= 1 && value <= total)
        jump((value - 1) * pageSize);
      else field.select();
    };
    const pageLabel = element("label", "Page ");
    pageLabel.append(field, " / " + total);
    const firstPage = button("«", "First page", () => jump(0));
    const lastPage = button("»", "Last page", () =>
      jump((total - 1) * pageSize),
    );
    const hunkLabel = element("span");
    hunkLabel.setAttribute("aria-live", "polite");
    const body = element("div", undefined, "body");
    let page = 0,
      active = 0;
    const previous = button("↑", "Previous hunk", () =>
      jump(hunks[active - 1] ?? hunks.at(-1)),
    );
    const next = button("↓", "Next hunk", () =>
      jump(hunks[active + 1] ?? hunks[0]),
    );
    const back = button("‹", "Previous page", () =>
      jump((page - 1) * pageSize),
    );
    const more = button("›", "Next page", () => jump((page + 1) * pageSize));
    if (window.glyph) {
      for (const [node, name] of [
        [previous, "arrow-up"],
        [next, "arrow-down"],
        [back, "caret-left"],
        [more, "caret-right"],
      ])
        node.replaceChildren(glyph(name, 16));
    }
    bar.append(label);
    if (hunks.length > 1) bar.append(previous, hunkLabel, next);
    if (total > 1) {
      const nav = element("div", undefined, "pages");
      nav.append(firstPage, back, pageLabel, more, lastPage);
      bar.append(nav);
    }
    container.replaceChildren(bar, body);
    function jump(index) {
      const dest = Math.floor(index / pageSize);
      if (dest !== page) draw(dest);
      const row = body.children[index % pageSize];
      let low = 0,
        high = hunks.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (hunks[mid] <= index) low = mid + 1;
        else high = mid;
      }
      active = Math.max(0, low - 1);
      hunkLabel.textContent = "Hunk " + (active + 1) + "/" + hunks.length;
      row.focus({ preventScroll: true });
      container.scrollTo(
        0,
        row.getBoundingClientRect().top -
          container.getBoundingClientRect().top +
          container.scrollTop -
          bar.offsetHeight,
      );
    }
    function context(rows, at, side) {
      const row = rows[at];
      const nearby = [row];
      for (const step of [-1, 1]) {
        for (
          let i = at + step;
          rows[i] && rows[i].kind !== "hunk" && Math.abs(i - at) <= contextSize;
          i += step
        ) {
          if (rows[i][side]) {
            nearby.push(rows[i]);
            break;
          }
        }
      }
      return nearby.map((r) => [r[side], r.text]);
    }
    function draw(dest) {
      page = dest;
      const { rows, first } = read(page);
      firstPage.disabled = back.disabled = page === 0;
      lastPage.disabled = more.disabled = page === total - 1;
      field.value = page + 1;
      const budget = { work: 1_000_000, chars: 16000 };
      const fragment = document.createDocumentFragment();
      for (let i = first; i < Math.min(rows.length, first + pageSize); i++) {
        const row = rows[i];
        const item = element("div", undefined, "row");
        item.classList.add("ld-" + row.kind);
        item.tabIndex = -1;
        if (row.old || row.next) {
          const line =
            row.next && openLine
              ? button(row.next, action + row.next, () =>
                  openLine(row.next, context(rows, i, "next")),
                )
              : element("span", row.next || "");
          const sign =
            row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
          const code = element("code");
          const old =
            row.kind === "del" && removedLine
              ? button(row.old, "Add note on removed line " + row.old, () =>
                  removedLine(row.old, context(rows, i, "old")),
                )
              : element("span", row.old || "");
          if (row.next && openLine) line.dataset.diffLine = row.next;
          if (row.kind === "del" && removedLine) {
            old.dataset.diffLine = row.old;
            old.dataset.removed = "";
          }
          item.append(old, line, element("span", sign), code);
          const pair = rows[row.pair];
          if (
            row.text.length <= Math.min(2048, budget.chars) &&
            pair &&
            pair.text.length <= 2048
          ) {
            budget.chars -= row.text.length;
            const added = row.kind === "add";
            highlight(
              code,
              added ? pair.text : row.text,
              added ? row.text : pair.text,
              added,
              budget,
            );
          } else if (
            row.text.length <= Math.min(1024, budget.chars) &&
            typeof paint === "function"
          ) {
            budget.chars -= row.text.length;
            paint(code, row.text);
          } else code.textContent = row.text;
          if (row.move !== undefined) {
            const target = rows[row.move];
            const desc = target.next
              ? "Moved to line " + target.next
              : "Moved from line " + target.old;
            const move = button(desc, desc, () => jump(row.move));
            move.className = "ld-move";
            code.append(move);
          }
        } else item.textContent = row.text;
        fragment.append(item);
      }
      body.replaceChildren(fragment);
      afterDraw?.();
    }
    draw(0);
    if (hunks.length)
      hunkLabel.textContent =
        hunks.length + (hunks.length === 1 ? " hunk" : " hunks");
    if (!count) body.textContent = "No changes relative to HEAD";
    container.scrollTo(0, 0);
  };
})();
