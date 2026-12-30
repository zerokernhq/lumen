from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from urllib.parse import urlsplit


BINARY = Path("lumen.exe" if os.name == "nt" else "lumen").resolve()


class SharedReader(unittest.TestCase):
    def test_bind_requires_explicit_private_address_and_read_only_directory(self):
        with tempfile.TemporaryDirectory() as root:
            for args in [["--share=0.0.0.0"], ["--share=8.8.8.8"], ["--share=192.168.1.999"],
                         ["--share=localhost"], *[["--share=127.0.0.1", flag] for flag in
                         ["--edit", "--workbench", "--git", "--agent=codex", "--lsp"]]]:
                with self.subTest(args=args):
                    p = subprocess.run([BINARY, root, "--port=0", "--no-open", *args],
                                       capture_output=True, timeout=4)
                    self.assertEqual(p.returncode, 2)

    def test_file_argument_cannot_share_siblings(self):
        with tempfile.TemporaryDirectory() as root:
            target = Path(root, "one.txt")
            target.write_text("hello")
            result = subprocess.run([BINARY, target, "--share=127.0.0.1", "--port=0", "--no-open"],
                                    capture_output=True, timeout=4)
            self.assertEqual(result.returncode, 2)

    def test_session_key_protects_all_files_including_initial_html(self):
        with tempfile.TemporaryDirectory() as root:
            Path(root, "note.txt").write_text("sample content")
            previous = ""
            for _ in range(2):
                with subprocess.Popen([BINARY, root, "--share=127.0.0.1", "--port=0", "--no-open"],
                                      stdout=subprocess.PIPE, text=True) as child:
                    try:
                        target = urlsplit(child.stdout.readline().strip())
                        self.assertEqual(target.hostname, "127.0.0.1")
                        self.assertTrue(target.fragment.startswith("access="))
                        key = target.fragment[7:]
                        self.assertEqual(len(key), 36)
                        self.assertNotEqual(key, previous)

                        def request(path, expected, method="GET", **headers):
                            c = HTTPConnection(target.hostname, target.port, timeout=3)
                            try:
                                c.request(method, path, headers=headers)
                                r = c.getresponse()
                                self.assertEqual(r.status, expected, path)
                                return r.read()
                            finally:
                                c.close()

                        html = request("/?path=note.txt", 200)
                        self.assertNotIn(key.encode(), html)
                        self.assertNotIn(b"sample content", html)
                        for endpoint in ["files", "file?path=note.txt", "image?path=note.txt",
                                         "search-file?path=note.txt", "stamp?path=note.txt", "projects"]:
                            request("/api/" + endpoint, 401, **{"X-Lumen-Access": previous})
                        auth = {"X-Lumen-Access": key}
                        self.assertEqual(json.loads(request("/api/files", 200, **auth)), ["note.txt"])
                        self.assertEqual(request("/api/file?path=note.txt", 200, **auth), b"sample content")
                        request("/api/files", 403, Origin="https://other.invalid", **auth)
                        request("/api/git?op=status", 403, **auth)
                        local = {**auth, "Origin": f"http://{target.netloc}", "X-Lumen": "1"}
                        for endpoint in ["save?path=note.txt", "stage", "suggest", "lsp"]:
                            request("/api/" + endpoint, 403, "POST", **local)
                        request("/api/search", 401, "POST")
                        previous = key
                    finally:
                        child.terminate()
