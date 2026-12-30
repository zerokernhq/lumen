"""Prepare signed downloads from a successful main build, without publishing."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import zipfile


REPOSITORY = "zerokernhq/lumen"
PLATFORMS = {"linux-x86_64", "macos-arm64", "windows-x86_64"}
NAMESPACE = "lumen-release"
ROOT = Path(__file__).resolve().parents[1]
SIGNERS = ROOT / "keys/allowed_signers"
NOTICES = (
    "LICENSE", "licenses/Pele.txt", "licenses/Phosphor.txt",
    "licenses/Blood/LICENSE", "licenses/Blood/THIRD-PARTY-NOTICES.md",
    "licenses/Blood/UNICODE-LICENSE.txt",
)


def api(path):
    return subprocess.check_output(["gh", "api", f"repos/{REPOSITORY}/{path}"])


def collect(run_id, destination):
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    path = f"actions/runs/{run_id}"
    run = json.loads(api(path))
    if (run["event"], run["head_branch"], run["head_sha"], run["path"], run["conclusion"]) != (
        "push", "main", commit, ".github/workflows/ci.yml", "success"
    ):
        raise ValueError("Choose a successful main build of the checked-out commit")
    artifacts = json.loads(api(path + "/artifacts"))
    items = artifacts["artifacts"]
    expected = {"lumen-" + platform for platform in PLATFORMS}
    if artifacts["total_count"] != len(expected) or {a["name"] for a in items} != expected:
        raise ValueError("Expected one artifact for each platform")

    checksums = [f"# Lumen {commit} GitHub Actions run {run_id}"]
    for item in sorted(items, key=lambda a: a["name"]):
        name = item["name"]
        workflow = item["workflow_run"]
        if item["expired"] or workflow["id"] != run_id or workflow["head_sha"] != commit:
            raise ValueError(f"Expired or mismatched build for {name}")
        data = api(f"actions/artifacts/{item['id']}/zip")
        digest = hashlib.sha256(data).hexdigest()
        if item["digest"] != "sha256:" + digest:
            raise ValueError(f"Artifact digest mismatch for {name}")
        binary = "lumen.exe" if name == "lumen-windows-x86_64" else "lumen"
        with zipfile.ZipFile(io.BytesIO(data)) as bundle:
            files = {binary, *NOTICES}
            if (sorted(bundle.namelist()) != sorted(files)
                    or not bundle.getinfo(binary).file_size or bundle.testzip()):
                raise ValueError(f"Invalid archive for {name}")
            for notice in NOTICES:
                text = bundle.read(notice).decode("utf-8").replace("\r\n", "\n")
                if text != (ROOT / notice).read_text(encoding="utf-8"):
                    raise ValueError(f"License mismatch in {name}: {notice}")
        (destination / f"{name}.zip").write_bytes(data)
        checksums.append(f"{digest}  {name}.zip")
    (destination / "SHA256SUMS").write_bytes(("\n".join(checksums) + "\n").encode())


def sign(destination, key):
    shutil.copyfile(SIGNERS, destination / "allowed_signers")
    files = [destination / f"lumen-{platform}.zip" for platform in sorted(PLATFORMS)]
    files.append(destination / "SHA256SUMS")
    subprocess.run(["ssh-keygen", "-Y", "sign", "-f", key, "-n", NAMESPACE, *files],
                   check=True)
    for file in files:
        with file.open("rb") as data:
            subprocess.run(["ssh-keygen", "-Y", "verify", "-f", SIGNERS, "-I", "lumen",
                            "-n", NAMESPACE, "-s", str(file) + ".sig"], stdin=data, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", type=int)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--key", required=True, type=Path)
    args = parser.parse_args()
    args.destination.mkdir(mode=0o700)
    collect(args.run_id, args.destination)
    sign(args.destination, args.key)


if __name__ == "__main__":
    main()
