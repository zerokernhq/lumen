import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

from fixture import write_cli


BINARY = Path("lumen.exe" if os.name == "nt" else "lumen").resolve()
PR = "https://github.com/owner/repo/pull/17"
MR = "https://gitlab.com/org/team/repo/-/merge_requests/19"
HEAD = "a" * 40


class TerminalActions(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                    "GIT_ALLOW_PROTOCOL": "file"}

    def call(self, *args, ok=True):
        result = subprocess.run([BINARY, *args], env=self.env, cwd=self.root, timeout=15,
                                capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode == 0, ok, result)
        self.assertNotIn("secret-diagnostic", result.stdout + result.stderr)
        return result.stdout

    def preview(self, *args):
        output = self.call(*args)
        return re.search(r"--confirm=[a-f0-9]{64}", output).group()

    def fake_forge(self):
        self.calls = self.root / "calls"
        self.head = self.root / "head"
        self.head.write_text(HEAD)
        self.fake = self.root / "forge.exe"
        write_cli(self.fake, """
import json,sys,pathlib
args = sys.argv[1:]
root = pathlib.Path(__file__).parent
assert args[:2] == ['api','--hostname']
if args[4]=='GET':
    head=(root/'head').read_text()
    print(json.dumps(dict(head=dict(sha=head),base=dict(sha='b'*40, ref='other' if (root/'retarget').exists() else 'main'),state='open') if args[2]=='github.com' else
                     dict(sha=head,state='opened',target_branch='main')))
else:
    assert '--input' in args
    data=pathlib.Path(args[args.index('--input')+1])
    assert 'untrusted' not in str(args)
    with (root/'calls').open('a') as f:
        print(json.dumps([args, json.loads(data.read_text())]),file=f)
    if (root/'error').exists():
        print('secret-diagnostic', file=sys.stderr)
        sys.exit(1)
    payload=json.loads(data.read_text())
    if (root/'empty').exists():
        print('null')
    elif args[4]=='PUT':
        print(json.dumps(dict(merged=not (root/'declined').exists(), state='merged')))
    elif args[2]=='github.com':
        states=dict(APPROVE='APPROVED', COMMENT='COMMENTED', REQUEST_CHANGES='CHANGES_REQUESTED')
        receipt=dict(id=3, state=states[payload['event']], commit_id=payload['commit_id'])
        if (root/'wrong-state').exists():
            receipt['state']='PENDING'
        if (root/'wrong-head').exists():
            receipt['commit_id']='b'*40
        print(json.dumps(receipt))
    else:
        print(json.dumps(dict(id=1, approved_by=[dict(user=dict(id=2))])))
""")
        self.env.update(LUMEN_GH=str(self.fake), LUMEN_GLAB=str(self.fake))

    def test_merge_and_approve_bind_head_and_check_result(self):
        self.fake_forge()
        for action, url, path in [
            ("--merge", PR, "repos/owner/repo/pulls/17/merge"),
            ("--squash", MR, "projects/org%2Fteam%2Frepo/merge_requests/19/merge"),
            ("--approve", PR, "repos/owner/repo/pulls/17/reviews"),
            ("--approve", MR, "projects/org%2Fteam%2Frepo/merge_requests/19/approve"),
        ]:
            token = self.preview(action, url)
            self.assertFalse(self.calls.exists())
            self.head.write_text("f"*40)
            self.call(action, url, token, ok=False)
            self.assertFalse(self.calls.exists())
            self.head.write_text(HEAD)
            self.call(action, url, token)
            argv, data = json.loads(self.calls.read_text())
            self.assertIn(path, argv)
            self.assertIn(HEAD, data.values())
            self.assertFalse(Path(argv[argv.index("--input")+1]).exists())
            if action == "--squash":
                self.assertIs(data["squash"], True)
            self.calls.unlink()
        token = self.preview("--merge", PR)
        (self.root / "retarget").touch()
        self.call("--merge", PR, token, ok=False)
        self.assertFalse(self.calls.exists())
        (self.root / "retarget").unlink()
        (self.root / "declined").touch()
        self.call("--merge", PR, token, ok=False)

    def test_scoped_review_and_preview_content(self):
        self.fake_forge()
        notes = self.root / "lumen-notes.json"
        draft = dict(path="app.rs", line=3, text="untrusted @draft", patch=PR, removed=True, head=HEAD)
        notes.write_text(json.dumps([draft]))
        token = self.preview("--comment", PR, notes)
        self.call("--comment", MR, notes, ok=False)
        self.call("--request-changes", PR, notes, token, ok=False)
        notes.write_text(json.dumps([dict(draft, text="changed")]))
        self.call("--comment", PR, notes, token, ok=False)
        self.assertFalse(self.calls.exists())
        notes.write_text(json.dumps([draft]))
        self.call("--comment", PR, notes, token)
        _, review = json.loads(self.calls.read_text())
        self.assertEqual(review["event"], "COMMENT")
        self.assertEqual(review["comments"], [dict(path="app.rs", line=3,
                         side="LEFT", body="untrusted @draft")])
        notes.write_text(json.dumps([dict(draft, patch=MR)]))
        self.calls.unlink()
        token = self.preview("--comment", MR, notes)
        self.call("--comment", MR, notes, token)
        argv, review = json.loads(self.calls.read_text())
        self.assertIn("projects/org%2Fteam%2Frepo/merge_requests/19/notes", argv)
        self.assertIn("untrusted @draft", review["body"])
        (self.root / "error").touch()
        self.call("--approve", PR, self.preview("--approve", PR), ok=False)

    def test_review_paths_are_metadata_not_workspace_reads(self):
        self.fake_forge()
        notes = self.root / "notes.json"
        for url in [PR, MR]:
            draft = dict(path=".github/workflows/check.yml", line=1, text="check", patch=url, head=HEAD)
            notes.write_text(json.dumps([draft, dict(draft, path="dist/app.js")]))
            self.assertIn(".github/workflows/check.yml", self.call("--comment", url, notes))
            for path in ["../outside", "a/../bad", "/absolute", "multi\nline"]:
                notes.write_text(json.dumps([dict(draft, path=path)]))
                self.call("--comment", url, notes, ok=False)

    def test_notes_require_reviewed_head_and_ignore_resolved(self):
        self.fake_forge()
        notes = self.root / "lumen-notes.json"
        for url in [PR, MR]:
            draft = dict(path="entry.js", line=1, text="check", patch=url)
            current = dict(draft, head=HEAD)
            for invalid in [draft, dict(draft, head="f"*40), dict(draft, head=HEAD[:7])]:
                notes.write_text(json.dumps([current, invalid]))
                self.call("--comment", url, notes, ok=False)
            notes.write_text(json.dumps([current, dict(draft, resolved=True)]))
            token = self.preview("--comment", url, notes)
            self.head.write_text("c"*40)
            self.call("--comment", url, notes, token, ok=False)
            self.head.write_text(HEAD)
            self.assertFalse(self.calls.exists())

    def test_unconfirmed_provider_response(self):
        self.fake_forge()
        (self.root / "empty").touch()
        for url in [PR, MR]:
            self.call("--approve", url, self.preview("--approve", url), ok=False)
        (self.root / "empty").unlink()
        for marker in ["wrong-state", "wrong-head"]:
            (self.root / marker).touch()
            self.call("--approve", PR, self.preview("--approve", PR), ok=False)
            (self.root / marker).unlink()

    def test_invalid_destinations(self):
        for args in [("--merge", PR+"?x"), ("--merge", PR.replace("github.com", "not-github.com")),
                     ("--approve", "https://codeberg.org/owner/repo/pulls/17"),
                     ("--push", ".", "--force"), ("--rebase", ".", "--exec=ls")]:
            self.call(*args, ok=False)

    @unittest.skipUnless(shutil.which("git"), "requires Git")
    def test_push_and_rebase_local_only(self):
        git = shutil.which("git")
        self.env["LUMEN_GIT"] = git
        def run(*args):
            return subprocess.check_output([git, *args], env=self.env, cwd=self.root, text=True, stderr=subprocess.PIPE).strip()
        run("init", "-b", "main")
        run("config", "user.name", "Test")
        run("config", "user.email", "test@example.invalid")
        run("commit", "--allow-empty", "-m", "base")
        run("init", "--bare", "remote.git")
        run("remote", "add", "origin", str(self.root / "remote.git"))
        run("push", "-u", "origin", "main")
        run("switch", "-c", "topic")
        (self.root / "a").write_text("a")
        run("add", "a")
        run("commit", "-m", "topic")
        run("switch", "main")
        run("commit", "--allow-empty", "-m", "advance")
        token = self.preview("--push", ".")
        self.assertNotEqual(run("rev-parse", "origin/main"), run("rev-parse", "HEAD"))
        run("commit", "--allow-empty", "-m", "advance again")
        self.call("--push", ".", token, ok=False)
        self.call("--push", ".", self.preview("--push", "."))
        self.assertEqual(run("rev-parse", "origin/main"), run("rev-parse", "HEAD"))
        run("commit", "--allow-empty", "-m", "remote advances")
        run("push")
        run("reset", "--soft", "HEAD^")
        rejected = self.preview("--push", ".")
        result = subprocess.run([BINARY, "--push", ".", rejected], env=self.env, cwd=self.root,
                                capture_output=True, timeout=15, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("non-fast-forward", result.stderr)
        run("switch", "topic")
        token = self.preview("--rebase", ".", "main")
        self.call("--rebase", ".", "main", token)
        self.assertEqual(run("rev-parse", "HEAD^"), run("rev-parse", "main"))
        (self.root / "a").write_text("dirty")
        self.call("--rebase", ".", "main", ok=False)
