import json
import os
import shutil
import socket
import subprocess
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlencode

from fixture import write_cli

GIT = shutil.which("git")


@unittest.skipUnless(GIT, "requires Git")
class GitReader(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git("init", "-b", "main")
        (self.root / "dir").mkdir()
        self.file = self.root / "dir/a b"
        self.file.write_bytes(b"original\n")
        (self.root / "gone").write_text("old\n")
        self.git("add", ".")
        self.git("commit", "-m", "initial")
        self.base = self.git("rev-parse", "HEAD").strip()
        self.git("tag", "v1.0")
        self.git("switch", "-c", "feature/test")
        (self.root / "committed").write_text("on branch\n")
        self.git("add", "committed")
        self.git("commit", "-m", "add file")
        self.file.write_text("working\n")
        (self.root / "gone").unlink()
        (self.root / "new").write_text("untracked\n")
        (self.root / ".env").write_text("hidden\n")
        self.start(self.root)

    def start(self, root, edit=False, binary=GIT, **env):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        server = subprocess.Popen(
            ["./lumen", root, str(self.port), "--git", *(["--edit"] if edit else [])],
            stdout=subprocess.PIPE,
            env={**os.environ, "LUMEN_GIT": binary, "GIT_CONFIG_NOSYSTEM": "1",
                 "GIT_CONFIG_GLOBAL": os.devnull, "XDG_CONFIG_HOME": str(self.root / ".xdg"), **env},
        )
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, timeout=5)
        self.addCleanup(server.terminate)
        self.assertEqual(server.stdout.readline().strip(), f"http://127.0.0.1:{self.port}/".encode())

    def git(self, *args, text=True):
        return subprocess.run(
            [GIT, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", *args],
            cwd=self.root,
            env={
                "PATH": os.path.dirname(GIT),
                "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": os.devnull,
                **({"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {}),
            },
            check=True,
            capture_output=True,
            text=text,
        ).stdout

    def request(self, op, status=200, post=False, payload=None, **params):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=6)
        try:
            query = urlencode({"op": op, **params})
            if post:
                connection.request("GET", "/api/files")
                response = connection.getresponse()
                workspace = response.headers["X-Workspace"]
                response.read()
                connection.request("POST", "/api/stage?" + query,
                                   body=json.dumps(payload) if payload is not None else None,
                                   headers={
                                       "Origin": f"http://127.0.0.1:{self.port}",
                                       "X-Lumen": "1", "X-Workspace": workspace,
                                       "Content-Type": "application/json",
                                   })
            else:
                connection.request("GET", "/api/git?" + query)
            response = connection.getresponse()
            self.assertEqual(response.status, status, (op, params))
            self.headers = response.headers
            return response.read().decode()
        finally:
            connection.close()

    def test_read_operations(self):
        index = self.root / ".git/index"
        before = index.read_bytes()
        changes = json.loads(self.request("status"))
        self.assertEqual(changes["branch"], "feature/test")
        self.assertEqual(changes["hidden"], 1)
        self.assertCountEqual(changes["files"], [
            {"path": "dir/a b", "status": "M", "staged": False, "unstaged": True},
            {"path": "gone", "status": "D", "staged": False, "unstaged": True},
            {"path": "new", "status": "?", "staged": False, "unstaged": True},
        ])
        self.assertIn("+working", self.request("diff", path="dir/a b"))
        self.assertIn("-old", self.request("diff", path="gone"))
        self.assertIn("initial", self.request("log"))
        self.assertIn("original", self.request("blame", path="dir/a b"))
        self.assertEqual(index.read_bytes(), before)

    def test_compare_refs(self):
        self.assertEqual(self.request("refs").splitlines(), ["feature/test", "main"])
        self.assertEqual(self.request("diff", path="committed"), "")
        for base in ["main", "v1.0", self.base]:
            changes = json.loads(self.request("compare", base=base))
            self.assertEqual(changes["branch"], base)
            self.assertCountEqual(changes["files"], [
                {"path": "committed", "status": "A", "staged": False, "unstaged": False},
                {"path": "dir/a b", "status": "M", "staged": False, "unstaged": False},
                {"path": "gone", "status": "D", "staged": False, "unstaged": False},
            ])
            self.assertIn("+on branch", self.request("diff", path="committed", base=base))

    def test_rejections(self):
        self.request("push", 400)
        self.request("diff", 400, path="../outside")
        self.request("diff", 400, path="dir")
        self.request("compare", 400)
        self.request("compare", 409, base="not-a-ref")
        for base in ["", "--stat", "main..HEAD", "main:gone", "HEAD@{1}", "x" * 129]:
            self.request("compare", 400, base=base)
            self.request("diff", 400, path="gone", base=base)
        self.file.write_bytes(b"x" * 2_000_000)
        self.assertGreater(len(self.request("diff", path="dir/a b")), 2_000_000)
        self.file.write_bytes(b"x" * 4_194_304)
        self.request("diff", 413, path="dir/a b")
        self.file.write_bytes(b"latin-1: \xe9\n")
        self.assertIn("not UTF-8", self.request("diff", 415, path="dir/a b"))
        self.git("config", "filter.demo.clean", "cat")
        self.request("status", 409)

    def test_history_and_review(self):
        commits = json.loads(self.request("commits"))
        self.assertEqual([c["subject"] for c in commits], ["add file", "initial"])
        self.assertEqual(commits[1]["id"], self.base)
        self.assertEqual(commits[1]["author"], "Test")
        self.assertIn("+on branch", self.request("commit", base=commits[0]["id"]))
        self.request("ahead", 409)
        self.request("ahead", 400, base="--help")
        self.assertEqual(json.loads(self.request("ahead", base="main")), commits[:1])
        self.git("branch", "--set-upstream-to=main")
        self.assertEqual(json.loads(self.request("ahead")), commits[:1])
        self.request("commit", 400, base="main")
        self.request("commit", 400, base="z" * 40)
        self.git("add", ".env")
        self.git("commit", "-m", "private")
        hidden_id = self.git("rev-parse", "HEAD").strip()
        self.assertEqual(self.request("commit", base=hidden_id), "")
        self.assertEqual(self.headers["X-Lumen-Hidden"], "1")
        review = json.loads(self.request("review", base="main"))
        self.assertEqual(review["hidden"], 1)
        self.assertEqual(review["files"], [{"path": "committed", "status": "A", "staged": False, "unstaged": False}])
        self.assertIn("+on branch", self.request("reviewDiff", path="committed", base="main"))
        self.assertEqual(self.request("reviewDiff", path="dir/a b", base="main"), "")
        self.request("reviewDiff", 400, path=".env", base="main")
        (self.root / ".env").write_text("more hidden\n")
        self.git("add", ".env", "new")
        self.git("commit", "-m", "mixed paths")
        patch = self.request("commit", base=self.git("rev-parse", "HEAD").strip())
        self.assertIn("+untracked", patch)
        self.assertNotIn("hidden", patch)
        self.assertEqual(self.headers["X-Lumen-Hidden"], "1")

    def test_workflow_and_generated_changes_are_counted(self):
        for name in [".github/workflows", "dist", "target", "node_modules"]:
            folder = self.root / name
            folder.mkdir(parents=True)
            (folder / "change.yml").write_text("private change\n")
            self.git("add", "-f", name)
        self.git("commit", "-m", "change CI")
        head = self.git("rev-parse", "HEAD").strip()
        self.assertEqual(self.request("commit", base=head), "")
        self.assertEqual(self.headers["X-Lumen-Hidden"], "4")
        self.assertEqual(json.loads(self.request("compare", base="main"))["hidden"], 4)

    def test_large_commit_and_branch_names(self):
        branch = "deps/pkg@2+3#é"
        self.git("branch", branch)
        self.assertIn(branch, self.request("refs").splitlines())
        self.assertIn("+working", self.request("diff", path="dir/a b", base=branch))
        for i in range(600):
            (self.root / ("component-" + "x" * 40 + str(i))).write_text("change\n")
        self.git("add", "component-*")
        self.git("commit", "-m", "many files")
        patch = self.request("commit", base=self.git("rev-parse", "HEAD").strip())
        self.assertEqual(patch.count("diff --git "), 600)

    def test_staging_uses_line_endings_and_identity_without_running_filters(self):
        config = self.root / ".testconfig"
        config.write_text("[core]\n\tautocrlf = true\n"
                          "[user]\n\tname = Reader\n\temail = reader@example.invalid\n"
                          '[filter "demo"]\n\tclean = touch marker\n')
        self.start(self.root, edit=True, GIT_CONFIG_GLOBAL=str(config))
        self.file.write_bytes(b"original\r\nworking\r\n")
        # Avoid a racy index entry so Git can reuse the working copy during diff.
        os.utime(self.file, (1700000000, 1700000000))
        patch = self.request("diff", path="dir/a b")
        self.assertNotIn("-original", patch)
        self.assertIn("+working", patch)
        self.request("stage", post=True, path="dir/a b")
        expected = b"original\nworking\n"
        self.assertEqual(self.git("cat-file", "blob", ":dir/a b", text=False), expected)
        stats = self.git("-c", "core.autocrlf=true", "diff", "--cached", "--numstat")
        self.assertEqual(stats.strip(), "1\t0\tdir/a b")
        preview = json.loads(self.request("preview", post=True))
        self.assertIn(" original\n+working\n", preview["patch"])
        draft = {key: preview[key] for key in ("head", "branch", "tree")}
        self.request("commit", post=True, payload=dict(draft, message="user defaults"))
        self.assertEqual(self.git("cat-file", "blob", "HEAD:dir/a b", text=False), expected)
        self.assertEqual(self.git("log", "-1", "--format=%an"), "Reader\n")
        (self.root / ".gitattributes").write_text("new filter=demo\n")
        self.assertIn("filter", self.request("stage", 409, post=True, path="new"))
        self.assertFalse((self.root / "marker").exists())
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_incomplete_config_cannot_stage_raw_crlf(self):
        config = self.root / ".settings"
        config.write_text("[core]\n\tautocrlf = true\n")
        wrapper = self.root / ".git-test.exe"
        write_cli(wrapper, f"""
import subprocess, sys
if "config" in sys.argv and "--null" in sys.argv:
    sys.exit(0)
sys.exit(subprocess.call([{GIT!r}, *sys.argv[1:]]))
""")
        self.start(self.root, edit=True, binary=str(wrapper), GIT_CONFIG_GLOBAL=str(config))
        self.file.write_bytes(b"original\r\nworking\r\n")
        self.assertIn("settings", self.request("stage", 409, post=True, path="dir/a b"))
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_stage_refuses_missing_filter_driver(self):
        self.start(self.root, edit=True)
        for name in ["lfs", "unspecified", "unset"]:
            (self.root / ".gitattributes").write_text(f"new filter={name}\n")
            self.assertIn("filter", self.request("stage", 409, post=True, path="new"))
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")

    def test_system_signing_and_local_overrides(self):
        config = self.root / ".system"
        config.write_text("[commit]\n\tgpgSign = true\n[core]\n\tautocrlf = true\n")
        self.start(self.root, edit=True, GIT_CONFIG_SYSTEM=str(config), GIT_CONFIG_NOSYSTEM="0")
        self.git("config", "core.autocrlf", "false")
        self.file.write_bytes(b"original\r\n")
        self.assertIn("-original", self.request("diff", path="dir/a b"))
        self.git("add", "new")
        self.assertIn("signed commit", self.request("preview", 409, post=True))
        self.git("config", "commit.gpgSign", "false")
        self.assertIn("+untracked", json.loads(self.request("preview", post=True))["patch"])

    def test_staging(self):
        self.request("stage", 403, post=True, path="new")
        self.start(self.root, edit=True)
        self.request("stage", 400, path="new")
        if os.name != "nt":
            (self.root / "link").symlink_to("new")
            (self.root / "parent").symlink_to("dir", target_is_directory=True)
        for path in ["dir", ".env", "../outside", "dir/../new", "missing", "link", "parent/a b"]:
            self.request("stage", 400, post=True, path=path)
        for path in ["new", "dir/a b", "gone"]:
            self.request("stage", post=True, path=path)
            self.assertEqual(self.git("diff", "--cached", "--name-only").strip(), path)
            files = json.loads(self.request("status"))["files"]
            entry = next(row for row in files if row["path"] == path)
            self.assertTrue(entry["staged"])
            self.assertFalse(entry["unstaged"])
            self.request("unstage", post=True, path=path)
            self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.assertEqual(self.file.read_text(), "working\n")
        self.file.unlink()
        self.file.parent.rmdir()
        self.request("stage", 400, post=True, path="dir")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.git("switch", "--orphan", "fresh")
        self.request("stage", post=True, path="new")
        self.request("unstage", post=True, path="new")
        self.assertEqual(self.git("ls-files"), "")

    def test_linked_worktree_and_trust(self):
        linked = self.root / "linked"
        self.git("worktree", "add", str(linked), "main")
        self.start(linked)
        self.assertEqual(json.loads(self.request("status"))["branch"], "main")
        # Git for Windows marks this file hidden, which disallows CREATE_ALWAYS.
        with (linked / ".git").open("r+", encoding="utf-8") as marker:
            marker.write(f"gitdir: {self.root / '.git'}\n")
            marker.truncate()
        self.request("status", 409)
        self.start(self.root, binary="git")
        self.request("status", 409)

    def prepare_commit(self):
        self.git("config", "--local", "user.name", "Test")
        self.git("config", "--local", "user.email", "test@example.invalid")
        self.git("add", "new", "dir/a b", "gone")
        self.start(self.root, edit=True)
        preview = json.loads(self.request("preview", post=True))
        self.assertEqual(preview["branch"], "feature/test")
        self.assertEqual(preview["head"], self.git("rev-parse", "HEAD").strip())
        self.assertCountEqual(
            [(f["path"], f["status"]) for f in preview.pop("files")],
            [("new", "A"), ("dir/a b", "M"), ("gone", "D")],
        )
        self.assertIn("+working", preview.pop("patch"))
        return dict(preview, message="local change")

    def test_commit_staged_only(self):
        self.request("preview", 403, post=True)
        self.request("commit", 403, post=True)
        draft = self.prepare_commit()
        self.file.write_text("unstaged edit")
        patch = json.loads(self.request("preview", post=True))["patch"]
        self.assertIn("+working", patch)
        self.assertNotIn("unstaged edit", patch)
        self.request("commit", 400, post=True, payload=dict(draft, message="  "))
        self.request("commit", 400, post=True, payload=dict(draft, message="A" * 8193))
        self.request("commit", 400, post=True, payload=dict(draft, message="invalid\0"))
        if os.name != "nt":
            for name in ["pre-commit", "post-commit", "reference-transaction"]:
                hook = self.root / ".git" / "hooks" / name
                hook.parent.mkdir(exist_ok=True)
                hook.write_text("#!/bin/sh\necho hook >> hook-ran\nexit 1\n")
                hook.chmod(0o700)
        draft["message"] = "--author=example\n\nNo shell $(echo x)"
        result = self.request("commit", post=True, payload=draft)
        self.assertFalse((self.root / "hook-ran").exists())
        self.assertEqual(result, self.git("rev-parse", "HEAD").strip())
        self.assertEqual(draft["head"], self.git("rev-parse", "HEAD^").strip())
        self.assertEqual(draft["tree"], self.git("rev-parse", "HEAD^{tree}").strip())
        self.assertEqual(self.git("log", "-1", "--format=%B").strip(), draft["message"])
        self.assertEqual(self.git("show", "HEAD:dir/a b"), "working\n")
        self.assertEqual(self.file.read_text(), "unstaged edit")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.request("commit", 409, post=True, payload=draft)
        self.request("preview", 409, post=True)

    def test_commit_rejects_changed_index_or_branch(self):
        draft = self.prepare_commit()
        self.file.write_text("changed")
        self.git("add", "dir/a b")
        self.request("commit", 409, post=True, payload=draft)
        self.file.write_text("working\n")
        self.git("add", "dir/a b")
        self.git("switch", "-c", "other")
        self.request("commit", 409, post=True, payload=draft)
        self.assertEqual(self.git("rev-parse", "HEAD").strip(), draft["head"])
        self.git("switch", "--detach")
        self.request("preview", 409, post=True)

    def test_commit_rejects_unsafe_index(self):
        draft = self.prepare_commit()
        self.git("config", "--local", "commit.gpgSign", "true")
        self.request("commit", 409, post=True, payload=draft)
        self.git("config", "--local", "--unset", "commit.gpgSign")
        (self.root / ".git/MERGE_HEAD").write_text(self.base + "\n")
        self.request("commit", 409, post=True, payload=draft)
        (self.root / ".git/MERGE_HEAD").unlink()
        self.git("add", ".env")
        self.request("preview", 409, post=True)
        if os.name != "nt":
            self.git("restore", "--staged", ".env")
            (self.root / "link").symlink_to("new")
            self.git("add", "link")
            self.request("preview", 409, post=True)
        self.assertEqual(self.git("rev-parse", "HEAD").strip(), draft["head"])
