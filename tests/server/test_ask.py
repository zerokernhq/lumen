import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class ReviewCommand(unittest.TestCase):
    def test_explicit_agent_selection(self):
        result = subprocess.run(
            ["./lumen", "--ask", ".", "missing.json"],
            env={**os.environ, "LUMEN_CODEX": "codex"},
            capture_output=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn(b"absolute path", result.stderr)

    @unittest.skipIf(os.name == "nt", "uses a POSIX test executable")
    def test_review_notes_as_one_argument(self):
        with tempfile.TemporaryDirectory() as tmp:
            tool = Path(tmp) / "test cli"
            tool.write_text(
                "#!/bin/sh\n"
                'test "$#" = 8 && test "$1" = exec && test "$4" = read-only '
                '&& test "$7" = -- || exit 1\n'
                'printf "%s" "$8"\n'
            )
            tool.chmod(0o700)
            notes = Path(tmp) / "notes.json"
            note = {"path": "a b.txt", "line": 1, "text": "hello\nsecond line"}
            for expected, name in [(0, "a b.txt"), (2, "../elsewhere")]:
                note["path"] = name
                notes.write_text(json.dumps([note]))
                result = subprocess.run(
                    ["./lumen", "--ask", tmp, notes],
                    env={**os.environ, "LUMEN_CODEX": str(tool)},
                    capture_output=True,
                )
                self.assertEqual(result.returncode, expected)
                if expected == 0:
                    self.assertIn(notes.read_bytes(), result.stdout)
