import json
import os
import socket
import subprocess
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import quote


class Editing(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "root"
        self.root.mkdir()
        (self.root / "src").mkdir()
        self.path = "src/a b.txt"
        self.file = self.root / self.path
        self.file.write_bytes(b"first")

    def start(self, *flags):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        server = subprocess.Popen(
            ["./lumen", self.root, str(self.port), *flags], stdout=subprocess.PIPE
        )
        self.addCleanup(server.__exit__, None, None, None)
        self.addCleanup(server.terminate)
        self.origin = f"http://127.0.0.1:{self.port}"
        self.assertIn(self.origin.encode(), server.stdout.readline())

    def request(self, api, path, status, data=None, headers=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(
                "POST" if data is not None else "GET",
                f"/api/{api}?path={quote(path)}",
                body=data,
                headers=headers or {},
            )
            response = conn.getresponse()
            body = response.read()
            self.assertEqual(response.status, status, (path, body[:120]))
            return response, body
        finally:
            conn.close()

    def revision(self):
        response, _ = self.request("file", self.path, 200)
        return response.headers["X-Revision"]

    def save(self, path, revision, data, status=200):
        _, body = self.request(
            "save", path, status, data,
            {"Origin": self.origin, "X-Lumen": "1", "X-Revision": revision},
        )
        if status == 200:
            return json.loads(body)["revision"]

    def test_read_only_default(self):
        self.start()
        self.save(self.path, self.revision(), b"wrong", 403)
        self.assertEqual(self.file.read_bytes(), b"first")

    def test_required_headers(self):
        self.start("--edit")
        headers = {"Origin": self.origin, "X-Lumen": "1", "X-Revision": self.revision()}
        for key in headers:
            partial = headers.copy()
            del partial[key]
            self.request("save", self.path, 400 if key == "X-Revision" else 403, b"bad", partial)
        headers["Origin"] = "https://other.invalid"
        self.request("save", self.path, 403, b"bad", headers)
        self.assertEqual(self.file.read_bytes(), b"first")

    def test_atomic_save_create_and_conflicts(self):
        self.start("--edit")
        self.file.chmod(0o751)
        original = self.revision()
        data = "café\r\n".encode()
        if os.name == "nt":
            saved = self.save(self.path, original, data)
        else:
            with self.file.open("rb") as old:
                saved = self.save(self.path, original, data)
                self.assertEqual(old.read(), b"first")
            self.assertEqual(self.file.stat().st_mode & 0o777, 0o751)
        self.assertEqual(saved, self.revision())
        self.save(self.path, original, b"stale", 409)
        self.save(self.path, "new", b"collision", 409)
        self.assertEqual(self.file.read_bytes(), data)
        self.file.write_bytes(b"external")
        self.save(self.path, saved, b"stale", 409)
        self.assertEqual(self.file.read_bytes(), b"external")
        self.file.unlink()
        self.save(self.path, saved, b"stale", 409)
        created = self.save(self.path, "new", b"")
        self.assertEqual(created, self.revision())
        if os.name != "nt":
            self.assertEqual(self.file.stat().st_mode & 0o077, 0)
        self.assertEqual(self.file.read_bytes(), b"")
        self.assertEqual(list(self.file.parent.iterdir()), [self.file])

    def test_same_size_external_edit_with_preserved_mtime(self):
        self.start("--edit")
        original = self.revision()
        info = self.file.stat()
        self.file.write_bytes(b"other")
        os.utime(self.file, ns=(info.st_atime_ns, info.st_mtime_ns))
        _, stamp = self.request("stamp", self.path, 200)
        self.assertNotEqual(stamp.decode(), original)
        self.assertEqual(stamp.decode(), self.revision())
        self.save(self.path, original, b"stale", 409)
        self.assertEqual(self.file.read_bytes(), b"other")

    def test_paths(self):
        self.start("--edit")
        for path in ["../outside", "src/../../outside", ".git/config", "src/.env", "/bad", "a\\b"]:
            self.save(path, "new", b"bad", 400)
        if os.name == "nt":
            for path in ["aux.txt", "a.txt:ads", "trailing."]:
                self.save(path, "new", b"bad", 400)
            return
        outside = self.root.parent / "outside"
        outside.write_bytes(b"private")
        (self.root / "alias").symlink_to(outside.parent)
        (self.root / "link").symlink_to(outside)
        self.save("alias/new", "new", b"bad", 404)
        self.save("alias/outside", self.revision(), b"bad", 404)
        self.save("link", "new", b"bad", 409)
        self.save("link", self.revision(), b"bad", 409)
        self.assertEqual(outside.read_bytes(), b"private")
        self.assertFalse((outside.parent / "new").exists())
        self.assertTrue((self.root / "link").is_symlink())

    def test_text_and_size_limits(self):
        self.start("--edit")
        revision = self.revision()
        self.save(self.path, revision, b"a\x00b", 415)
        self.save(self.path, revision, b"\xff", 415)
        self.assertEqual(self.file.read_bytes(), b"first")
        self.request(
            "save", self.path, 413, b"",
            {"Content-Length": "1048577", "X-Lumen": "1",
             "Origin": self.origin, "X-Revision": revision},
        )
        self.save(self.path, revision, b"a" * 1048576)
        self.file.write_bytes(b"a" * 1048577)
        self.save(self.path, self.revision(), b"bad", 413)
        self.file.write_bytes(b"\0")
        _, stamp = self.request("stamp", self.path, 200)
        self.save(self.path, stamp.decode(), b"bad", 415)
        self.assertEqual(self.file.read_bytes(), b"\0")
        self.file.write_bytes(b"read only")
        self.addCleanup(self.file.chmod, 0o644)
        self.file.chmod(0o444)
        self.save(self.path, self.revision(), b"bad", 403)
        self.assertEqual(self.file.read_bytes(), b"read only")
