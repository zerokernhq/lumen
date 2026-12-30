import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest
from urllib.request import urlopen

from fixture import write_cli


BINARY = Path("lumen.exe" if os.name == "nt" else "lumen").resolve()
URL = "https://github.com/example/tools/pull/42"
MR = "https://gitlab.com/example/team/tools/-/merge_requests/42"


@unittest.skipUnless(shutil.which("git"), "requires Git")
class Checkout(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "trusted repo"
        self.root.mkdir()
        self.env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        HOME=temp.name, LUMEN_GIT=shutil.which("git"))
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.source = self.root / "source.txt"
        self.source.write_text("before\n")
        self.git("add", ".")
        self.git("commit", "-m", "base")
        self.base = self.git("rev-parse", "HEAD")
        self.git("switch", "-c", "topic")
        self.source.write_bytes(b"reviewed\n")
        self.git("commit", "-am", "change")
        self.head = self.git("rev-parse", "HEAD")
        self.git("switch", "main")
        self.source.write_text("unsaved\n")
        self.git("remote", "add", "origin", "git@github.com:example/tools.git")
        hook = self.root / ".git/hooks/post-checkout"
        hook.write_bytes(("#!/bin/sh\ntouch " + shlex.quote(Path(temp.name).as_posix() + "/ran") + "\n").encode())
        hook.chmod(0o700)
        self.provider()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, env=self.env, text=True).strip()

    def provider(self, gitlab=False, head=None):
        data = {"title": "Updated review"}
        if gitlab:
            data["diff_refs"] = {"base_sha": self.base, "head_sha": head or self.head}
        else:
            data.update(base={"sha": self.base}, head={"sha": head or self.head})
        fake = self.root.parent / "provider.exe"
        write_cli(fake, f"print({json.dumps(data)!r})")
        self.env["LUMEN_GLAB" if gitlab else "LUMEN_GH"] = str(fake)

    def command(self, url):
        return [BINARY, self.root, "--checkout=" + url, "--port=0", "--no-open"]

    def review(self, url):
        with subprocess.Popen(self.command(url), env=self.env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, text=True) as child:
            try:
                addr = child.stdout.readline().strip()
                if not addr:
                    self.fail(child.stderr.read())
                def get(route):
                    with urlopen(addr + route, timeout=5) as response:
                        return response.read().decode()
                self.assertEqual(json.loads(get("api/files")), ["source.txt"])
                self.assertEqual(get("api/file?path=source.txt"), "reviewed\n")
                self.assertIn("+reviewed", get("api/pull"))
                with urlopen(addr + "api/review-title", timeout=5) as response:
                    self.assertEqual(response.headers.get("X-Review-Head"), self.head)
                    self.assertEqual(response.read(), b"Updated review")
                self.assertNotIn("unsaved", get("api/pull"))
                self.assertEqual(self.git("branch", "--show-current"), "main")
                self.assertEqual(self.source.read_text(), "unsaved\n")
                self.assertFalse((self.root.parent / "ran").exists())
            finally:
                child.terminate()
        paths = [line[9:] for line in self.git("worktree", "list", "--porcelain").splitlines()
                 if line.startswith("worktree ")]
        self.assertEqual(len(paths), 2)
        return Path(paths[1])

    def test_worktree_reopens_without_resetting_edits(self):
        tree = self.review(URL)
        self.assertEqual(self.review(URL), tree)
        (tree / "source.txt").write_text("private edits")
        result = subprocess.run(self.command(URL), env=self.env, capture_output=True, timeout=6)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"worktree", result.stderr)
        self.assertEqual((tree / "source.txt").read_text(), "private edits")

    def test_rejects_project_execution_and_remote_rewrites(self):
        result = subprocess.run([*self.command(URL), "--lsp"], env=self.env,
                                capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 2)
        config = self.root.parent / "global-config"
        config.write_text('[url "file:///unknown/"]\n    insteadOf = git@github.com:\n')
        result = subprocess.run(self.command(URL), env=self.env | {"GIT_CONFIG_GLOBAL": str(config)},
                                capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 2)

    def test_gitlab_nested_namespace(self):
        self.git("remote", "set-url", "origin", "https://gitlab.com/example/team/tools")
        self.provider(gitlab=True)
        self.review(MR)

    def test_wrong_project_or_invalid_revision_never_checks_out(self):
        for url in [URL.replace("tools", "tool"), URL, "https://other.test/owner/name/pull/2"]:
            self.provider(head="--upload-pack=invalid")
            result = subprocess.run(self.command(url), env=self.env, capture_output=True, timeout=6)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn(b"127.0.0.1", result.stdout)
            self.assertEqual(self.git("worktree", "list").count("\n"), 0)
