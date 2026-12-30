from pathlib import Path
from base64 import b64encode
from hashlib import sha256
from gzip import compress

web = Path("web")
themes = (web / "themes.js").read_text(encoding="utf-8")
page = (web / "index.html").read_text(encoding="utf-8")
for name in ("controls.css", "reader.css", "dialogs.css", "panels.css", "selection.css", "reader.js"):
    page = page.replace(f"/* {name} */", (web / name).read_text(encoding="utf-8"))
page = page.replace("/* themes.js */", themes)
icons = (web / "icons.svg").read_text(encoding="utf-8")
icons = icons.replace('<symbol id="', '<symbol id="lu-').replace('<svg ', '<svg aria-hidden="true" style="display:none" ', 1)
page = page.replace("</body>", icons + "</body>")
script = page.split("<script>", 1)[1].split("</script>", 1)[0]
digest = b64encode(sha256(script.encode()).digest()).decode()
assets = {"page": page, "script_hash": digest}
for name in ("lsp.js", "projects.js", "projects.html", "logo.svg", "views.js", "views.css", "search.js", "diff.js", "diff.css", "actions.js", "review.js"):
    assets[name.replace(".", "_")] = (web / name).read_text(encoding="utf-8")
assets["projects_js"] = assets["projects_js"].replace("/* themes.js */", themes)
picker = assets["projects_html"].replace("/* projects.css */", (web / "projects.css").read_text(encoding="utf-8"))
picker_icons = ("folder", "git-pull-request", "magnifying-glass", "caret-right", "arrow-left", "push-pin", "x")
sprite = "\n".join(line for line in icons.splitlines() if not line.startswith("<symbol") or any(f'id="lu-{name}"' in line for name in picker_icons))
picker = picker.replace("/* controls.css */", (web / "controls.css").read_text(encoding="utf-8"))
assets["projects_html"] = picker.replace("</body>", sprite + "</body>")
assets["actions_js"] += "\n" + (web / "agent.js").read_text(encoding="utf-8")
renderer = Path("scripts/.modules/pele/dist/pele.js")
if not renderer.is_file():
    raise SystemExit("Install diagram renderer using pnpm --dir scripts install --frozen-lockfile --modules-dir .modules")
# A long byte literal lowers to individual stores. Strings stay in static data.
packed = compress(renderer.read_bytes(), compresslevel=9, mtime=0)
assets["pele_data"] = b64encode(packed).decode("ascii")
with Path("src/page.blood").open("w", encoding="utf-8", newline="\n") as out:
    print("namespace lumen", file=out)
    for key, value in assets.items():
        if '"####' in value:
            raise ValueError(f"raw string delimiter in {key}")
        print(f'pub fn {key}() -> str {{ r####"{value}"#### }}', file=out)
