import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fixture import cleanup_workspace, write_cli


BINARY = Path("lumen.exe" if os.name == "nt" else "lumen").resolve()


class Launch(unittest.TestCase):
    def test_release_version(self):
        result = subprocess.run([BINARY, "--version"], capture_output=True, text=True,
                                timeout=5, check=True)
        self.assertRegex(result.stdout, r"^lumen [0-9]+\.[0-9]+\.[0-9]+\n\Z")
        self.assertFalse(result.stderr)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(cleanup_workspace, temp)
        self.root = Path(temp.name)
        self.source = self.root / "src" / "résumé & #1.py"
        self.source.parent.mkdir()
        self.source.write_bytes(b"# first\nprint('hello')\n")

    def start(self, *args, cwd=None, **env):
        server = subprocess.Popen([BINARY, *args], cwd=cwd or self.root, stdout=subprocess.PIPE,
                                  env={**os.environ, **env})
        self.addCleanup(server.__exit__, None, None, None)
        self.addCleanup(server.terminate)
        self.url = server.stdout.readline().decode().strip()
        self.parsed = urlsplit(self.url)
        self.assertEqual(self.parsed.hostname, "127.0.0.1")
        self.assertGreater(self.parsed.port, 0)

    def request(self, path, status=200, **headers):
        connection = HTTPConnection(self.parsed.hostname, self.parsed.port, timeout=5)
        try:
            connection.request("GET", path, headers=headers)
            response = connection.getresponse()
            self.assertEqual(response.status, status)
            return response.read()
        finally:
            connection.close()

    def test_positional_public_review_needs_no_cli_or_local_files(self):
        self.start("https://github.com/example/project/pull/123", "--no-open", "--port=0",
                   LUMEN_GH=str(self.root / "absent"))
        self.assertEqual(json.loads(self.request("/api/files")), [])
        self.request("/api/file?path=src/example.py", 403)
        self.request("/api/projects", 403)

    def test_relative_file_line_and_port_zero(self):
        self.start("--no-open", "--port", "0", f"src/{self.source.name}:2:5")
        self.assertEqual(parse_qs(self.parsed.query), {"path": ["src/" + self.source.name], "line": ["2"]})
        self.assertIn(b"hello", self.request("/?" + self.parsed.query))
        self.request("/api/files", Origin=f"http://{self.parsed.netloc}")
        self.request("/api/files", 403, Host="other.invalid")

    def test_absolute_file_inside_checkout(self):
        (self.root / ".git").mkdir()
        self.start(f"{self.source}:1", "-no-open", "-port=0", cwd=self.source.parent)
        self.assertEqual(json.loads(self.request("/api/files")), ["src/" + self.source.name])
        self.assertEqual(parse_qs(self.parsed.query)["path"], ["src/" + self.source.name])

    def test_port_collision(self):
        with socket.socket() as other:
            other.bind(("127.0.0.1", 0))
            other.listen()
            port = other.getsockname()[1]
            self.start(".", str(port), "--no-open")
            self.assertNotEqual(self.parsed.port, port)
            self.request("/api/files")
            self.request("/api/files", 403, Origin=f"http://127.0.0.1:{port}")

    @unittest.skipUnless(os.name == "posix", "requires unprivileged symlinks")
    def test_relative_file_cannot_switch_workspace_through_link(self):
        workspace = self.root / "workspace"
        workspace.mkdir()
        (workspace / "link").symlink_to(self.source.parent)
        result = subprocess.run([BINARY, f"link/{self.source.name}:2", "0", "--no-open"],
                                cwd=workspace, capture_output=True, timeout=2)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"http://127.0.0.1", result.stdout)

    def test_invalid_options(self):
        (self.source.parent / ".hidden").touch()
        for args in [["--port", "65536"], [".", "0", "--port", "0"], ["--no-open", "--open"],
                     ["src/.hidden:1"], ["https://other.invalid/foo"], ["--agent=codex"]]:
            with self.subTest(args=args):
                result = subprocess.run([BINARY, *args], cwd=self.root, capture_output=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(b"http://127.0.0.1", result.stdout)

    def test_explicit_browser_receives_single_encoded_url(self):
        browser = self.root / "custom browser.exe"
        write_cli(browser, """
import os, sys
from pathlib import Path
Path(os.environ["OPEN_LOG"]).write_text(chr(10).join(sys.argv[1:]))
""")
        log = self.root / "log"
        self.start("--open", self.source, "--port=0", BROWSER=str(browser), OPEN_LOG=str(log))
        for _ in range(100):
            if log.exists() and log.stat().st_size:
                break
            time.sleep(0.02)
        self.assertEqual(log.read_text().splitlines(), [self.url])
        self.assertEqual(parse_qs(self.parsed.query)["path"], [self.source.name])
