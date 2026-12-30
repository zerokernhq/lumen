"""Check a GitHub pull_request event or gh pr view --json headRefName,body."""

import json
import re
import sys

data = json.load(sys.stdin)
pr = data.get("pull_request", data)
branch = pr["head"]["ref"] if "head" in pr else pr["headRefName"]
body = re.sub(r"<!--.*?-->", "", pr.get("body") or "", flags=re.DOTALL)
errors = []

if not re.fullmatch(
    r"(feat|fix|docs|test|perf|refactor|ci|chore|improve)/[a-z0-9]+(?:-[a-z0-9]+)*",
    branch,
):
    errors.append(
        "Use type/short-description, for example fix/file-history. "
        "See Contributing in README.md"
    )

sections = re.split(r"^##[ \t]+(.+)$", body, flags=re.MULTILINE)
filled = {
    title.strip().lower()
    for title, content in zip(sections[1::2], sections[2::2])
    if content.strip()
}
for title in ("Summary", "Preview", "Local tests"):
    if title.lower() not in filled:
        errors.append(f"Fill in the ## {title} section of the pull request")

if errors:
    sys.exit("\n".join(errors))
