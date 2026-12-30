// Shared by the reader and project picker. The default pair lives in CSS.
function setupThemes(picker, changed) {
  const colors =
    "bg soft fg edge muted accent selected hover violet gold sky".split(" ");
  const dark = {
    dark: "",
    fjord:
      "091724 102232 eff9ff 2d475a adc4d9 70e5ed 213f55 173147 c7b2ff b5e9c3 96ccff",
    pine: "0d1a16 142620 effaf0 314b40 b5cdbf abed96 254737 1a352b e0b5ff f1da99 92dcdc",
    aubergine:
      "1d1221 28192d fef1fb 503554 d0b9ce f4a6e3 47274a 35203a d9c6ff e2df9b 9bdafa",
    ember:
      "1e1410 2b1e18 fff1e2 503c34 d0baab ffac73 492f24 3a251c ffb0bf b7dea6 99dcf4",
    indigo:
      "10132b 191e3c f3f1ff 383e66 bcc2e5 b6baff 30365a 242a4e fbb0df b8ebbf 89dfff",
    carbon:
      "000000 101010 ffffff 555555 d4d4d4 f6ff72 363636 202020 e8bdff caffbd 94edff",
  };
  const light = {
    light: "",
    linen:
      "fff8e9 f7efdc 2d2418 d5c8ad 625644 86410a ece0c3 f4e9ce 763377 35601b 115784",
    glacial:
      "f3f9ff eaf2fa 112539 bdcede 405870 005580 d5e6f4 e0ecf7 583198 156047 164584",
    sage: "f3f9f1 e9f2e6 142d20 bed2c0 41594b 0b603e d3e6d4 e1eddf 843567 48570c 085880",
    rose: "fff6f6 f9eded 321920 dcc4c9 66454e 923050 f1dbe0 f6e5e9 65358c 14604f 18527a",
    iris: "f9f7ff f0edfa 211d39 cec6e5 51496a 5934a6 e2daf5 e9e3f7 883659 115d51 244d90",
    chalk:
      "f6f7f8 ebeef0 080a0b aeb6bf 333d44 003080 d8dee4 e3e7eb 550976 0d5124 023e66",
  };
  const system = matchMedia("(prefers-color-scheme: light)");
  const root = document.documentElement;
  if (picker) {
    picker.add(new Option("System", "system"));
    for (const [label, themes] of Object.entries({
      Dark: dark,
      Light: light,
    })) {
      const group = document.createElement("optgroup");
      group.label = label;
      for (const name of Object.keys(themes))
        group.append(new Option(name[0].toUpperCase() + name.slice(1), name));
      picker.append(group);
    }
    picker.onchange = () => select(picker.value);
  }
  let theme = "dark";
  function restore() {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem("lumen:theme"));
    } catch {
      saved = null;
    }
    theme =
      typeof saved === "string" &&
      (saved === "system" ||
        Object.hasOwn(light, saved) ||
        Object.hasOwn(dark, saved))
        ? saved
        : "dark";
    apply();
  }
  function apply() {
    const isLight =
      theme === "system" ? system.matches : Object.hasOwn(light, theme);
    root.classList.toggle("light", isLight);
    const values = (light[theme] || dark[theme] || "").split(" ");
    colors.forEach((key, i) =>
      root.style.setProperty("--" + key, values[i] ? "#" + values[i] : ""),
    );
    if (picker) picker.value = theme;
    changed?.(theme, isLight);
  }
  function select(name) {
    theme = name;
    apply();
    try {
      localStorage.setItem("lumen:theme", JSON.stringify(theme));
    } catch {
      /* Keep this tab usable without storage. */
    }
  }
  restore();
  system.onchange = apply;
  window.addEventListener("storage", (e) => {
    if (e.key === "lumen:theme" || e.key === null) restore();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) restore();
  });
  return select;
}
