import json
import os
import socket
import subprocess
import tempfile
import unittest
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path

from fixture import write_cli


URL = "https://github.com/demo-team/example/pull/123"
MR_URL = "https://gitlab.com/demo-team/sub_group/tools/example/-/merge_requests/123"
TITLE = 'Fix "résumé" rendering in 日本語 <main> ' + "and preserve history across nested projects " * 4 + "on mobile"
METADATA = json.dumps({"id": 123, "project": {"title": "nested"}, "title": TITLE}, ensure_ascii=False).encode()
PATCH = b"diff --git a/example b/example\n--- a/example\n+++ b/example\n@@ -1 +1 @@\n-old\n+new\n"


class PullReader(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.fake = self.root / "fake gh.exe"
        self.calls = self.root / "calls"
        self.env = {
            **{k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ},
            "LUMEN_GH": str(self.fake), "LUMEN_GLAB": str(self.root / "fake glab.exe"),
            "GH_DEBUG": "api", "GLAB_DEBUG_HTTP": "1",
            "GH_CONFIG_DIR": str(self.root / "github"), "GLAB_CONFIG_DIR": str(self.root / "gitlab"),
        }
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]

    def fake_cli(self, body, gitlab=False, metadata=None):
        if metadata is None:
            metadata = f"sys.stdout.buffer.write({METADATA!r})"
        program = f"""
import os, sys
if {gitlab!r}:
    endpoint = 'projects/demo-team%2Fsub_group%2Ftools%2Fexample/merge_requests/123'
    base = ['api', '--hostname', 'gitlab.com', '--method', 'GET']
    diff = base + [endpoint + '/raw_diffs']
    assert 'GLAB_CONFIG_DIR' in os.environ and 'GH_CONFIG_DIR' not in os.environ
else:
    endpoint = 'repos/demo-team/example/pulls/123'
    base = ['api', '--hostname', 'github.com', '--method', 'GET']
    diff = base + ['-H', 'Accept:application/vnd.github.diff', endpoint]
    assert 'GH_CONFIG_DIR' in os.environ and 'GLAB_CONFIG_DIR' not in os.environ
    assert os.environ.get('GH_PROMPT_DISABLED') == '1'
assert 'GH_DEBUG' not in os.environ and 'GLAB_DEBUG_HTTP' not in os.environ
is_metadata = sys.argv[1:] == base + [endpoint]
assert is_metadata or sys.argv[1:] == diff
with open({str(self.calls)!r}, 'a') as f:
    print('metadata' if is_metadata else 'diff', file=f)
if is_metadata:
    {metadata}
    sys.exit(0)
{body}
"""
        fake = Path(self.env["LUMEN_GLAB" if gitlab else "LUMEN_GH"])
        write_cli(fake, program)

    def command(self, url=URL, flag="--pr="):
        return ["./lumen", self.root, str(self.port), flag + url]

    def test_startup_fetch_only(self):
        self.check_startup_fetch(URL, "--pr=")

    def test_gitlab_nested_group(self):
        self.check_startup_fetch(MR_URL, "--mr=")

    def test_gitlab_pr_option(self):
        self.check_startup_fetch(MR_URL, "--pr=")

    def test_metadata_failure_keeps_diff_available(self):
        self.check_startup_fetch(URL, "--pr=", "print('private', file=sys.stderr); sys.exit(1)")

    def test_metadata_too_large_keeps_diff_available(self):
        self.check_startup_fetch(MR_URL, "--mr=", "import json; print(json.dumps({'title': 'too large', 'body': 'x' * 1048576}))")

    def test_invalid_metadata_keeps_diff_available(self):
        self.check_startup_fetch(URL, "--pr=", "print('private')")

    def check_startup_fetch(self, url, flag, metadata=None):
        self.fake_cli(f"sys.stdout.buffer.write({PATCH!r})", gitlab=url == MR_URL, metadata=metadata)
        server = subprocess.Popen(self.command(url, flag), env=self.env, stdout=subprocess.PIPE)
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, timeout=5)
        self.addCleanup(server.terminate)
        self.assertEqual(server.stdout.readline(), f"http://127.0.0.1:{self.port}/\n".encode())
        for path in ["/api/files", "/api/pull", "/api/review-title", "/api/pull?url=other", "/api/review-title"]:
            with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as connection:
                connection.request("GET", path)
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                if path == "/api/files":
                    self.assertEqual(response.getheader("X-Pull"), url)
                elif path == "/api/review-title":
                    self.assertEqual(response.read(), TITLE.encode() if metadata is None else b"")
                else:
                    self.assertEqual(response.read(), PATCH)
        self.assertCountEqual(self.calls.read_text().splitlines(), ["diff", "metadata"])

    def test_does_not_attach_a_new_head_to_an_old_patch(self):
        for url, flag in [(URL, "--pr="), (MR_URL, "--mr=")]:
            self.calls.unlink(missing_ok=True)
            # Simulate a push just after the provider serves the patch.
            metadata = (
                f"import json; history = open({str(self.calls)!r}).read(); "
                "sha = ('b' if 'diff' in history else 'a') * 40; "
                "print(json.dumps(dict(title='Review', head=dict(sha=sha), sha=sha)))"
            )
            self.fake_cli(f"sys.stdout.buffer.write({PATCH!r})", gitlab=url == MR_URL, metadata=metadata)
            with self.subTest(url=url), subprocess.Popen(
                self.command(url, flag), env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE
            ) as server:
                try:
                    self.assertEqual(server.stdout.readline(), b"")
                    self.assertEqual(server.wait(timeout=5), 2)
                    self.assertIn(b"Review changed", server.stderr.read())
                finally:
                    server.terminate()

    def test_invalid_url_never_runs_cli(self):
        for url in [URL, MR_URL]:
            self.fake_cli("sys.exit(1)", gitlab=url == MR_URL)
            result = subprocess.run(self.command(url + "?bad"), env=self.env, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(self.calls.exists())

    def test_reject_bad_responses_without_echoing_subprocess_output(self):
        for body, reason in [
            ("print('private'); print('private', file=sys.stderr); sys.exit(1)", b"Cannot fetch"),
            ("print('private')", b"unexpected content"),
            ("sys.stdout.buffer.write(bytes([255]))", b"UTF-8"),
            ("sys.stdout.buffer.write(b'x' * 4194305)", b"4 MiB"),
        ]:
            with self.subTest(reason=reason):
                self.fake_cli(body)
                result = subprocess.run(self.command(), env=self.env, capture_output=True, timeout=10)
                self.assertEqual(result.returncode, 2)
                self.assertIn(reason, result.stderr)
                self.assertNotIn(b"private", result.stdout + result.stderr)

    def test_public_forge_urls_only_resolve_in_the_browser(self):
        from urllib.parse import quote
        targets = [
            ("https://codeberg.org/demo-org/public/pulls/42",
             "https://codeberg.org/api/v1/repos/demo-org/public/pulls/42.diff"),
            ("https://bitbucket.org/demo-org/public/pull-requests/42",
             "https://api.bitbucket.org/2.0/repositories/demo-org/public/pullrequests/42/diff"),
        ]
        self.fake_cli("sys.exit(1)")
        for url, endpoint in targets:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                self.port = sock.getsockname()[1]
            with self.subTest(url=url), subprocess.Popen(
                self.command(url), env=self.env, stdout=subprocess.PIPE
            ) as server:
                try:
                    self.assertTrue(server.stdout.readline().startswith(b"http://127.0.0.1:"))
                    with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as conn:
                        conn.request("GET", "/api/files")
                        self.assertEqual(conn.getresponse().getheader("X-Pull"), url)
                    for link in (url, url.replace(".org/", ".org@bad.invalid/"),
                                 url + "/extra", url.replace("public", ".."),
                                 url.replace("public", "%2f"), url.replace("/42", "/0"),
                                 url.replace("/42", "/042"), url.replace("/42", "/-1")):
                        with closing(HTTPConnection("127.0.0.1", self.port, timeout=5)) as conn:
                            conn.request("GET", "/api/review-url?url=" + quote(link, safe=""))
                            response = conn.getresponse()
                            if link == url:
                                self.assertEqual(response.status, 200)
                                self.assertEqual(response.read().decode(), endpoint)
                            else:
                                self.assertEqual(response.status, 400)
                finally:
                    server.terminate()
        self.assertFalse(self.calls.exists())
