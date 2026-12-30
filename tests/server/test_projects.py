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
