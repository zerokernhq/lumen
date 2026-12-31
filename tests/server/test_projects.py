import json
import os
import socket
import subprocess
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import quote


class Projects(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for name in ["one", "two spaces", ".hidden", "node_modules"]:
            folder = self.root / name
            folder.mkdir()
            (folder / "file.txt").write_text(name)
        if os.name != "nt":
            (self.root / "link").symlink_to(self.root.parent, target_is_directory=True)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.origin = f"http://127.0.0.1:{self.port}"

    def start(self, *flags):
        server = subprocess.Popen(["./lumen", self.root, str(self.port), *flags],
                                  stdout=subprocess.PIPE)
        self.addCleanup(server.__exit__, None, None, None)
        self.addCleanup(server.terminate)
        self.assertIn(self.origin.encode(), server.stdout.readline())

    def request(self, path, project="", expected=200, data=None, **headers):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            if project:
                headers["X-Lumen-Project"] = "path=" + quote(project)
            headers["Origin"] = self.origin
            conn.request("GET" if data is None else "POST", path, data, headers)
            result = conn.getresponse()
            self.assertEqual(result.status, expected, path)
            return result.read(), result.headers
        finally:
            conn.close()

    def test_isolated_folders_and_stale_writes(self):
        (self.root / "one" / ".git").mkdir()
        self.start("--workbench", "--edit")
        names, _ = self.request("/api/projects")
        self.assertEqual({item["name"]: item["git"] for item in json.loads(names)},
                         {"one": True, "two spaces": False})
        keys = []
        for project in ["one", "two spaces"]:
            files, headers = self.request("/api/files", project)
            self.assertEqual(json.loads(files), ["file.txt"])
            keys.append(headers["X-Workspace"])
            content, _ = self.request("/api/file?path=file.txt", project)
            self.assertEqual(content.decode(), project)
        self.assertNotEqual(*keys)
        self.request("/api/save?path=new.txt", "one", 409, b"stale",
                     **{"X-Workspace": keys[1], "X-Lumen": "1", "X-Revision": "new"})
        self.assertFalse((self.root / "one/new.txt").exists())
        for invalid in ["..", ".hidden", "node_modules", "one/../two spaces", "/tmp", "link"]:
            self.request("/api/files", invalid, 404)
        self.assertIn(b"projects.js", self.request("/")[0])
        self.assertNotIn(b"two spaces", self.request("/?project=one&path=two%20spaces/file.txt")[0])

    def test_projects_disabled_in_direct_mode(self):
        self.start()
        self.request("/api/projects", expected=403)
        self.request("/api/files", "one", 403)

    def test_notice_when_index_cannot_include_deep_files(self):
        folder = self.root.joinpath(*["d"] * 64)
        folder.mkdir(parents=True)
        (folder / "deep").write_text("deep")
        self.start()
        files, headers = self.request("/api/files")
        self.assertIn("one/file.txt", json.loads(files))
        self.assertEqual(headers.get("X-Index-Limit"), "true")

    @unittest.skipIf(os.name == "nt", "POSIX shell stand-in")
    def test_file_reads_during_git(self):
        import time
        script = self.root / "slow"
        script.write_text('#!/bin/sh\necho yes > waiting\n/bin/sleep 1.5\nexit 1\n')
        script.chmod(0o755)
        (self.root / ".git").mkdir()
        with subprocess.Popen(["./lumen", self.root, str(self.port), "--git"],
                              stdout=subprocess.PIPE, env={**os.environ, "LUMEN_GIT": str(script)}) as server:
            try:
                self.assertIn(self.origin.encode(), server.stdout.readline())
                conn = HTTPConnection("127.0.0.1", self.port, timeout=6)
                self.addCleanup(conn.close)
                conn.request("GET", "/api/git?op=status")
                for _ in range(150):
                    if (self.root / "waiting").exists():
                        break
                    time.sleep(0.02)
                self.assertTrue((self.root / "waiting").exists())
                started = time.monotonic()
                self.assertEqual(self.request("/api/file?path=one/file.txt")[0], b"one")
                self.assertLess(time.monotonic() - started, 1)
            finally:
                server.terminate()
