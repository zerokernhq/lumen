import json
import os
import socket
import subprocess
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path


class Reader(unittest.TestCase):
    def test_read_only_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src").mkdir()
            source = root / "src/a b.blood"
            source.write_text("// café\n")
            (root / ".env").write_text("hidden")
            if os.name != "nt":
                (root / "link").symlink_to(source)
                (root / "alias").symlink_to(root / "src", target_is_directory=True)
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                port = probe.getsockname()[1]
            (root / "binary").write_bytes(b"a\x00b")
            with subprocess.Popen(
                ["./lumen", tmp, str(port)], stdout=subprocess.PIPE
            ) as server:
                try:
                    self.assertIn(f"127.0.0.1:{port}".encode(), server.stdout.readline())

                    def request(url, status, method="GET", data=None, **headers):
                        conn = HTTPConnection("127.0.0.1", port, timeout=3)
                        try:
                            conn.request(method, url, body=data, headers=headers)
                            result = conn.getresponse()
                            self.assertEqual(result.status, status, url)
                            return result.read()
                        finally:
                            conn.close()

                    self.assertCountEqual(
                        json.loads(request("/api/files", 200)),
                        ["src/a b.blood", "binary"],
                    )
                    search = {
                        "paths": ["binary", "src/a b.blood"],
                        "query": "CAFé",
                        "sensitive": False,
                        "limit": 10,
                        "budget": 1 << 20,
                    }
                    result = json.loads(request("/api/search", 200, "POST", json.dumps(search)))
                    self.assertEqual(result["hits"], [
                        {"path": "src/a b.blood", "line": 1, "snippet": "// café"}
                    ])
                    self.assertEqual(result["skipped"], 1)
                    # Invalid UTF-8 still consumes the byte budget. Leave a file that
                    # would cross the batch boundary for the next search request.
                    (root / "malformed").write_bytes(b"\xff")
                    (root / "one").write_bytes(b"a" * (2 << 20))
                    (root / "two").write_bytes("CAFé\n".encode().ljust(2 << 20, b"b"))
                    batch = dict(search, paths=["malformed", "one", "two"], budget=8 << 20)
                    result = json.loads(request("/api/search", 200, "POST", json.dumps(batch)))
                    self.assertEqual(result, dict(hits=[], examined=1, skipped=1, bytes=(2 << 20) + 1))
                    batch["paths"] = batch["paths"][result["examined"] + result["skipped"]:]
                    result = json.loads(request("/api/search", 200, "POST", json.dumps(batch)))
                    self.assertEqual(result["hits"], [{"path": "two", "line": 1, "snippet": "CAFé"}])
                    for paths in [["../outside"], [".env"], ["a"] * 33]:
                        search["paths"] = paths
                        request("/api/search", 400, "POST", json.dumps(search))
                    url = "/api/file?path=src%2Fa%20b.blood"
                    self.assertEqual(request(url, 200), source.read_bytes())
                    large = root / "large.py"
                    large.write_bytes(b"print(42)\n" * 4000)
                    for line in (1, 901):
                        page = request(f"/?path=large.py&line={line}", 200)
                        inline = page.split(b'<script id="initial" type="application/json">', 1)[1]
                        preview = json.loads(inline.split(b"</script>", 1)[0])
                        self.assertTrue(preview["partial"])
                        text = preview["text"]
                        self.assertTrue(text.endswith("\n"))
                        self.assertEqual(text, "print(42)\n" * (line + 128))
                    self.assertEqual(request("/api/file?path=large.py", 200), large.read_bytes())
                    for path, status in [
                        ("link", 404),
                        ("alias/a%20b.blood", 404),
                        ("binary", 415),
                        ("%2e%2e%2foutside", 400),
                        (".env", 400),
                    ]:
                        request("/api/file?path=" + path, status)
                    source.write_text("</script><script>alert(1)</script>")
                    page = request("/?path=src%2Fa%20b.blood&line=1", 200)
                    self.assertIn(b"alert(1)", page)
                    self.assertNotIn(b"<script>alert(1)", page)
                    source.write_text("// café\n")
                    stamp = url.replace("/file?", "/stamp?")
                    before = request(stamp, 200)
                    source.write_text("// test!\n")
                    self.assertNotEqual(request(stamp, 200), before)
                    source.write_text("// café\n")
                    request("/api/image?path=src/a%20b.blood", 415)
                    (root / "sample.png").write_bytes(b"\x89PNG\r\n\x1a\n")
                    request("/api/image?path=sample.png", 200)
                    request("/api/image?path=link", 404)
                    request("/api/git?op=status", 403)
                    request(url, 403, Host="other.invalid")
                    request(url, 403, Origin="https://other.invalid")
                    request(url, 405, "POST")
                    self.assertEqual(source.read_text(), "// café\n")
                finally:
                    server.terminate()
