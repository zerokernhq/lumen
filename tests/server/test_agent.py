import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path

from fixture import cleanup_workspace, write_cli


class Agent(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(cleanup_workspace, temp)
        self.home = Path(temp.name)
        self.root = self.home / "workspace"
        self.root.mkdir()
        self.source = self.root / "test.py"
        self.original = "\r\n".join(f"line {i}" for i in range(1, 101)).encode()
        self.source.write_bytes(self.original)
        self.agent = self.home / "fake.exe"
        self.env = {
            **{k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ},
            "HOME": str(self.home),
            "PATH": os.defpath,
            "LUMEN_CODEX": str(self.agent),
            "LUMEN_CLAUDE": str(self.agent),
            "TEST_SECRET": "private",
        }
        self.log = self.home / "log"
        self.reply = dict(before="line 50", after="updated", summary="fixed")
        self.fake("print(json.dumps(" + repr(self.reply) + "))")

    def fake(self, code):
        write_cli(self.agent, f"""
import json,os,sys
from pathlib import Path
assert 'TEST_SECRET' not in os.environ
Path({str(self.log)!r}).write_text(json.dumps([sys.argv[1:], sys.stdin.read(), os.getcwd()]))
{code}
""")

    def start(self, *args):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        server = subprocess.Popen(
            ["./lumen", self.root, str(self.port), *args],
            stdout=subprocess.PIPE, env=self.env,
        )
        self.addCleanup(server.__exit__, None, None, None)
        self.addCleanup(server.terminate)
        self.server = server
        origin = f"http://127.0.0.1:{self.port}"
        self.assertIn(origin.encode(), server.stdout.readline())
        response, _ = self.request("files")
        headers = response.headers
        self.provider = headers.get("X-Agent")
        self.headers = {
            "Content-Type": "application/json",
            "X-Agent": self.provider,
            "Origin": origin,
            "X-Lumen": "1",
            "X-Workspace": headers["X-Workspace"],
        }
        self.payload = dict(path="test.py", line=50, comment="avoid $(cmd)",
                            revision=self.request("file?path=test.py")[0].headers["X-Revision"])

    def request(self, api, status=200, body=None, headers=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("POST" if body else "GET", "/api/" + api, body, headers or {})
            res = conn.getresponse()
            raw = res.read()
            expected = status if isinstance(status, tuple) else (status,)
            self.assertIn(res.status, expected, raw[:150])
            return res, raw
        finally:
            conn.close()

    def suggest(self, status=200, **kwargs):
        return self.poll(self.payload | kwargs, status)

    def poll(self, data, status):
        for _ in range(80):
            response, raw = self.request("suggest", (202, status), json.dumps(data), self.headers)
            if response.status != 202:
                return raw
            data = json.loads(raw)
            time.sleep(0.025)
        self.fail("agent polling timed out")

    def test_nonblocking(self):
        self.start("--edit", "--agent=codex")
        self.fake("import time; time.sleep(0.5); print(json.dumps(" + repr(self.reply) + "))")
        _, raw = self.request("suggest", 202, json.dumps(self.payload), self.headers)
        self.request("files")
        self.request("suggest", 404, json.dumps({"token": "unknown"}), self.headers)
        self.suggest(429)
        self.source.write_text("changed")
        self.poll(json.loads(raw), 409)
        self.request("suggest", 404, raw, self.headers)

    def test_default(self):
        self.start("--edit")
        self.assertEqual(self.provider, "")
        self.suggest(403)
        self.assertFalse(self.log.exists())

    def test_startup_guards(self):
        for args, program in [
            (["--agent=codex"], str(self.agent)),
            (["--edit", "--agent=codex"], "local"),
            (["--edit", "--agent=codex"], ""),
            (["--edit", "--agent=unknown"], str(self.agent)),
        ]:
            result = subprocess.run(["./lumen", self.root, "7878", *args],
                                    env=self.env | {"LUMEN_CODEX": program},
                                    capture_output=True, timeout=2)
            self.assertEqual(result.returncode, 2)

    def test_no_dispatch(self):
        self.start("--edit", "--agent=codex")
        for key in self.headers:
            self.request("suggest", {"X-Workspace": 409, "Content-Type": 415}.get(key, 403),
                         json.dumps(self.payload), {k:v for k,v in self.headers.items() if k != key})
        self.suggest(400, path="../fake")
        self.suggest(400, line=0)
        self.suggest(400, line=101)
        self.suggest(400, comment=" ")
        self.suggest(400, comment="x" * 5000)
        turn = dict(summary="fixed", replacement="updated", followup="try again")
        self.suggest(400, history=[turn] * 5)
        self.suggest(400, history=[turn | {"followup": " "}])
        self.suggest(400, history=[turn | {"followup": "a" * 2049}])
        self.suggest(400, history=[turn | {"replacement": "b" * 1025}])
        self.source.write_text("new")
        self.suggest(409, history=[turn])
        self.suggest(409)
        self.assertFalse(self.log.exists())

    def test_invalid_source(self):
        self.start("--edit", "--agent=codex")
        self.request("suggest", 400, "malformed", self.headers)
        self.request("suggest", 403, json.dumps(self.payload), self.headers | {"X-Agent": "claude"})
        self.suggest(400, path=".hidden")
        (self.root / "link").symlink_to(self.source)
        self.suggest(404, path="link")
        for data, status in [(b"x" * 12289, 413), (b"x" * 1048577, 413),
                             (b"a\x00b", 415), (b"\xff", 415)]:
            self.source.write_bytes(data)
            stamp = self.request("stamp?path=test.py")[1].decode()
            self.suggest(status, line=1, revision=stamp)
        self.assertFalse(self.log.exists())

    def test_blank_and_deletion(self):
        self.source.write_bytes(b"\nnext\n")
        self.start("--edit", "--agent=codex")
        for line, before, after in [(1, "", "added"), (2, "next", "")]:
            expected = dict(before=before, after=after, summary="fix")
            self.fake("print(json.dumps(" + repr(expected) + "))")
            self.assertEqual(json.loads(self.suggest(line=line)), expected)

    def test_codex(self):
        self.start("--agent=codex", "--edit")
        self.assertEqual(self.provider, "codex")
        self.assertEqual(json.loads(self.suggest()), self.reply)
        argv, data, cwd = json.loads(self.log.read_text())
        self.assertNotIn(self.payload["comment"], str(argv))
        self.assertIn(self.payload["comment"], data)
        self.assertIn("line 50", data)
        self.assertNotIn("line 19", data)
        self.assertNotIn("line 81", data)
        self.assertNotEqual(str(self.root), cwd)
        self.assertIn("read-only", argv)
        self.assertIn("--ignore-user-config", argv)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_bom_and_trailing_newline(self):
        self.source.write_bytes(b"\xef\xbb\xbfline 50\r\n")
        self.start("--agent=codex", "--edit")
        self.suggest(400, line=2)
        self.assertEqual(json.loads(self.suggest(line=1)), self.reply)

    def test_bare_claude_auth(self):
        self.env.update(ANTHROPIC_API_KEY="example", CLAUDE_CODE_OAUTH_TOKEN="unused")
        self.start("--agent=claude", "--edit")
        self.fake("assert os.environ['ANTHROPIC_API_KEY'] == 'example'\n"
                  "assert 'CLAUDE_CODE_OAUTH_TOKEN' not in os.environ\n"
                  "print(json.dumps(" + repr(self.reply) + "))")
        self.assertEqual(json.loads(self.suggest()), self.reply)
        self.fake("sys.exit(1)")
        self.assertIn(b"ANTHROPIC_API_KEY", self.suggest(502))

    def test_claude(self):
        self.start("--agent=claude", "--edit")
        self.assertEqual(self.provider, "claude")
        for newline in ("\n", "\r\n"):
            fenced = newline.join(["```json", json.dumps(self.reply), "```"]).encode()
            self.fake(f"sys.stdout.buffer.write({fenced!r})")
            with self.subTest(newline=newline):
                self.assertEqual(json.loads(self.suggest()), self.reply)
        args = json.loads(self.log.read_text())[0]
        self.assertEqual(args[args.index("--tools") + 1], "")
        self.assertIn("--bare", args)
        self.assertIn("--no-session-persistence", args)

    def test_large_suggestion_and_explicit_save(self):
        self.start("--edit", "--agent=codex")
        self.fake(r"print(json.dumps(dict(before='line 50', after='line 50' + '\na'*100001, summary='add lines')))")
        change = json.loads(self.suggest())
        self.assertEqual(change["after"], "line 50" + "\na" * 100001)
        self.assertEqual(self.source.read_bytes(), self.original)
        edited = self.original.replace(b"line 50", change["after"].replace("\n", "\r\n").encode())
        self.request("save?path=test.py", 200, edited,
                     self.headers | {"X-Revision": self.payload["revision"]})
        self.assertEqual(self.source.read_bytes(), edited)

    def test_exact_suggestion_limits(self):
        self.source.write_bytes(b"line 50")
        self.start("--edit", "--agent=codex")
        self.fake("body = json.dumps(dict(before='line 50', after='a'*1048576, summary='ok'))\n"
                  "sys.stdout.write(body.ljust(2097152))")
        self.assertEqual(len(json.loads(self.suggest(line=1))["after"]), 1048576)

    def test_large_suggestion_limits(self):
        self.start("--edit", "--agent=codex")
        for replacement in ["'a'*1048577", "'a'*1048576", r"'a\n'*400000 + 'z'"]:
            self.fake(f"print(json.dumps(dict(before='line 50', after={replacement}, summary='too big')))")
            self.suggest(413)
        self.fake("print(' '*2097152 + json.dumps(" + repr(self.reply) + "))")
        self.suggest(502)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_bad_output(self):
        self.start("--agent=codex", "--edit")
        for bad in ["print('private')", "sys.exit(3)", "print('x'*100000)",
                    "print(json.dumps(dict(before='line 40', after='x', summary='y')))",
                    "print(json.dumps(dict(before='line 50', after='line 50', summary='y')))"]:
            self.fake(bad)
            self.assertNotIn(b"private", self.suggest(502))
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_agent_progress_with_git_worker(self):
        self.start("--edit", "--agent=codex", "--git")
        self.fake("import time; time.sleep(.5); print(json.dumps(" + repr(self.reply) + "))")
        _, raw = self.request("suggest", 202, json.dumps(self.payload), self.headers)
        res, data = self.request("suggest", 202, raw, self.headers | {"Accept": "text/event-stream"})
        self.assertEqual(res.headers["X-Agent-Bytes"], "0")
        self.assertEqual(json.loads(self.poll(json.loads(data), 200)), self.reply)

    def test_event_stream_reports_real_progress_not_agent_output(self):
        self.start("--edit", "--agent=codex")
        self.fake("import time; sys.stdout.buffer.write(b' '*124); sys.stdout.flush(); time.sleep(0.65); print(json.dumps(" + repr(self.reply) + "))")
        _, raw = self.request("suggest", 202, json.dumps(self.payload), self.headers)
        conn = HTTPConnection("127.0.0.1", self.port, timeout=3)
        self.addCleanup(conn.close)
        conn.request("POST", "/api/suggest", raw, self.headers | {"Accept": "text/event-stream"})
        response = conn.getresponse()
        self.assertEqual(response.status, 200)
        self.assertTrue(response.headers["Content-Type"].startswith("text/event-stream"))
        events = []
        for line in response:
            if line.startswith(b"data:"):
                events.append(json.loads(line[5:]))
                if len(events) == 1:
                    self.request("files")
        self.assertTrue(any(e["bytes"] == 124 and not e["done"] for e in events))
        self.assertTrue(events[-1]["done"])
        self.assertNotIn("updated", str(events))
        self.assertEqual(json.loads(self.poll(json.loads(raw), 200)), self.reply)

    def test_validated_batch_can_reject_any_stale_or_mismatched_file(self):
        self.start("--edit", "--agent=codex")
        other = self.root / "other.py"
        other.write_bytes(b"a\nb\n")
        expected = [self.reply, dict(before="b", after="beta", summary="rename")]
        fenced = "\r\n".join(["```json", json.dumps(expected), "```"]).encode()
        self.fake(f"sys.stdout.buffer.write({fenced!r})")
        revision = self.request("file?path=other.py")[0].headers["X-Revision"]
        second = dict(path="other.py", line=2, comment="rename", revision=revision)
        self.poll({"requests": [self.payload, self.payload]}, 400)
        self.poll({"requests": [self.payload, second | {"revision": "old"}]}, 409)
        self.assertFalse(self.log.exists())
        batch = {"requests": [self.payload, second]}
        self.assertEqual(json.loads(self.poll(batch, 200)), expected)
        sent = json.loads(self.log.read_text())[1].splitlines()[-1]
        self.assertEqual([i["path"] for i in json.loads(sent)], ["test.py", "other.py"])
        self.fake("print(json.dumps(" + repr(expected[::-1]) + "))")
        self.poll(batch, 502)
        self.fake("print(json.dumps(" + repr(expected) + "))")
        _, ticket = self.request("suggest", 202, json.dumps(batch), self.headers)
        other.write_text("new")
        self.poll(json.loads(ticket), 409)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_custom_adapter_gets_only_its_model_and_token(self):
        self.env.update(LUMEN_AGENT=str(self.agent), LUMEN_MODEL="team/local-model:latest",
                        LUMEN_AGENT_TOKEN="example", ANTHROPIC_API_KEY="other", CODEX_API_KEY="other")
        self.start("--edit", "--agent=custom")
        self.fake("assert 'CODEX_API_KEY' not in os.environ and 'ANTHROPIC_API_KEY' not in os.environ\n"
                  "assert os.environ['LUMEN_AGENT_TOKEN']=='example'\n"
                  "assert os.environ['LUMEN_MODEL']=='team/local-model:latest'\n"
                  "print(json.dumps(" + repr(self.reply) + "))")
        self.assertEqual(self.provider, "custom")
        self.assertEqual(json.loads(self.suggest()), self.reply)
        self.assertEqual(json.loads(self.log.read_text())[0], [])

    def test_model_is_one_argument_and_rejects_flags(self):
        result = subprocess.run(["./lumen", self.root, "--edit", "--agent=codex", "--port=0"],
                                env=self.env | {"LUMEN_MODEL": "--dangerous"}, capture_output=True, timeout=2)
        self.assertEqual(result.returncode, 2)
        self.env.update(LUMEN_MODEL="my-model", LUMEN_AGENT_TOKEN="private")
        self.start("--edit", "--agent=codex")
        self.fake("assert 'LUMEN_AGENT_TOKEN' not in os.environ\nprint(json.dumps(" + repr(self.reply) + "))")
        self.suggest()
        argv = json.loads(self.log.read_text())[0]
        self.assertEqual(argv[argv.index("--model") + 1], "my-model")

    def test_server_stop_terminates_active_agent_group(self):
        self.start("--edit", "--agent=codex", "--lsp")
        late = self.home / "late"
        self.fake(f"import time; time.sleep(.8); Path({str(late)!r}).touch()")
        self.request("suggest", 202, json.dumps(self.payload), self.headers)
        for _ in range(100):
            if self.log.exists():
                break
            time.sleep(.02)
        self.assertTrue(self.log.exists())
        self.server.terminate()
        self.server.wait(timeout=3)
        time.sleep(1)
        self.assertFalse(late.exists(), "agent continued after server shutdown")
