import json
import os
import subprocess
import shutil
import tempfile
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlsplit

from fixture import cleanup_workspace, write_cli

BINARY = Path("lumen.exe" if os.name == "nt" else "lumen").resolve()


class Intelligence(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(cleanup_workspace, temp)
        self.root = Path(temp.name) / "project & space"
        self.root.mkdir()
        self.source = self.root / "main.c"
        self.source.write_text("int inc(int n) {return n+1;}\nint main() {return inc(1);}\n")

    def start(self, *flags, **env):
        server = subprocess.Popen([BINARY, self.root, "--no-open", "--port=0", *flags],
                                  stdout=subprocess.PIPE, env={**os.environ, **env})
        self.addCleanup(server.__exit__, None, None, None)
        self.addCleanup(server.terminate)
        self.origin = server.stdout.readline().decode().strip().rstrip("/")
        self.assertTrue(self.origin)
        _, headers = self.request("/api/files")
        self.key = headers["X-Workspace"]
        data, headers = self.request("/api/file?path=main.c")
        self.payload = dict(path="main.c", line=1, character=20, op="definition",
                            revision=headers["X-Revision"])

    def request(self, path, data=None, status=200, **headers):
        conn = HTTPConnection("127.0.0.1", urlsplit(self.origin).port, timeout=3)
        try:
            if data is not None:
                opts = {"X-Workspace": self.key, "Origin": self.origin, "X-Lumen": "1",
                        "Content-Type": "application/json", **headers}
                conn.request("POST", path, json.dumps(data), opts)
            else:
                conn.request("GET", path)
            r = conn.getresponse()
            body = r.read()
            self.assertEqual(r.status, status, body)
            return body, r.headers
        finally:
            conn.close()

    def test_disabled(self):
        self.start()
        self.request("/api/lsp", self.payload, 403)

    def test_invalid_or_stale(self):
        self.start("--lsp")
        self.request("/api/lsp", self.payload, 403, Origin="http://other.invalid")
        self.request("/api/lsp", self.payload, 409, **{"X-Workspace": "stale"})
        self.request("/api/lsp", dict(self.payload, path="../escape"), 400)
        self.request("/api/lsp", dict(self.payload, op="executeCommand"), 400)
        self.source.write_text("changed")
        self.request("/api/lsp", self.payload, 409)

    def query(self, operation):
        data, _ = self.request("/api/lsp", dict(self.payload, op=operation), 202)
        ticket = json.loads(data)
        for _ in range(500):
            time.sleep(0.04)
            conn = HTTPConnection("127.0.0.1", urlsplit(self.origin).port, timeout=2)
            try:
                conn.request("POST", "/api/lsp", data, {"Origin": self.origin, "X-Lumen": "1",
                             "X-Workspace": self.key, "Content-Type": "application/json"})
                response = conn.getresponse()
                reply = response.read()
                self.assertIn(response.status, (200, 202), reply)
                if response.status == 200:
                    return json.loads(reply)
                self.assertEqual(ticket, json.loads(reply))
            finally:
                conn.close()
        self.fail("no reply")

    @unittest.skipUnless(shutil.which("blood"), "requires the Blood SDK")
    def test_blood_definition_with_agent_mode(self):
        (self.root / "src").mkdir()
        (self.root / "package.blood").write_text('Package { name: "demo", entry: "demo.main" }\n')
        text = "namespace demo\nfn inc(n: i32) -> i32 { n + 1 }\npub fn main() -> i32 { inc(1) }\n"
        (self.root / "src/demo.blood").write_text(text)
        self.start("--lsp", "--edit", "--agent=custom", LUMEN_AGENT=str(BINARY))
        _, headers = self.request("/api/file?path=src/demo.blood")
        self.payload.update(path="src/demo.blood", line=2, character=24,
                            revision=headers["X-Revision"])
        result = self.query("definition")["result"]
        if isinstance(result, list):
            result = result[0]
        self.assertTrue(result["uri"].endswith("/src/demo.blood"))
        self.assertEqual(result["range"]["start"]["line"], 1)

    @unittest.skipUnless(os.environ.get("TEST_CLANGD"), "optional clangd integration")
    def test_native_clangd(self):
        self.start("--lsp", LUMEN_LSP=os.environ["TEST_CLANGD"])
        data = self.query("definition")
        self.assertEqual(data["result"][0]["range"]["start"]["line"], 0)
        self.assertIn("inc", str(self.query("hover")["result"]))
        self.assertGreaterEqual(len(self.query("references")["result"]), 2)
        self.assertIn("main", str(self.query("incomingCalls")["result"]))
        self.assertTrue(self.query("diagnostics")["published"])

    def fake_server(self):
        script = self.root / "stub.exe"
        write_cli(script, r'''
import json,sys,pathlib,time
with open("started","a") as f:
    f.write("x")
if pathlib.Path("slow").exists(): time.sleep(13)
def emit(msg):
    data = json.dumps({"jsonrpc":"2.0", **msg}, ensure_ascii=False).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(data) + data[:-5])
    sys.stdout.buffer.flush()
    sys.stdout.buffer.write(data[-5:])
    sys.stdout.buffer.flush()
current = None
while True:
    header = sys.stdin.buffer.readline()
    if not header: break
    n = int(header.split(b":")[1])
    sys.stdin.buffer.readline()
    message=json.loads(sys.stdin.buffer.read(n))
    method=message["method"]
    if method=="textDocument/didClose":
        assert current == message["params"]["textDocument"]["uri"]
        current = None
    if method=="textDocument/didOpen":
        assert current is None
        doc=message["params"]["textDocument"]
        current=doc["uri"]
        if current.endswith("/main.c"):
            assert doc["text"].startswith("int inc")
            emit({"method":"textDocument/publishDiagnostics", "params":{"uri":current, "diagnostics":[{"message":"check","range":{"start":{"line":1}}}]}})
        else:
            assert current.endswith("/other.c") and doc["text"].startswith("int dec")
    if method=="textDocument/hover":
        assert current == message["params"]["textDocument"]["uri"]
    if "id" in message:
        result={"capabilities":{}} if method=="initialize" else {"contents":"âβé"}
        emit({"result":result, "id":message["id"]})
''')
        self.start("--lsp", LUMEN_LSP=str(script))
        self.assertFalse((self.root / "started").exists())

    def test_idle_launch_split_frames_and_server_reuse(self):
        self.fake_server()
        for _ in range(2):
            data = self.query("hover")
            self.assertEqual(data["result"]["contents"], "âβé")
            self.assertEqual(data["diagnostics"][0]["message"], "check")
            self.assertTrue(data["root"].endswith("/"))
        self.assertEqual((self.root / "started").read_text(), "x")

    def test_switch_files_in_one_session(self):
        if os.environ.get("TEST_SLOW_LSP"):
            (self.root / "slow").touch()
        self.fake_server()
        self.assertEqual(self.query("hover")["result"]["contents"], "âβé")
        (self.root / "other.c").write_text(self.source.read_text().replace("inc", "dec"))
        _, headers = self.request("/api/file?path=other.c")
        self.payload.update(path="other.c", revision=headers["X-Revision"])
        result = self.query("hover")
        self.assertEqual(result["result"]["contents"], "âβé")
        self.assertEqual(result["diagnostics"], [])
        self.assertFalse(result["published"])
        self.assertEqual((self.root / "started").read_text(), "x")
