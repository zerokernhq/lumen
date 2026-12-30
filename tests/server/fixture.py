"""Run isolated fake providers with real process arguments and streams."""

from functools import cache
from pathlib import Path
import subprocess
import sys
import tempfile
import time


# Windows requires a real executable. Build once with the project's toolchain
# and use the same launcher everywhere to exercise the same process boundary.
@cache
def launcher():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "package.blood").write_text('Package { name: "fixture", entry: "fixture.main" }\n')
        (root / "src").mkdir()
        (root / "src/main.blood").write_text("""
namespace fixture

pub fn main() -> u8 fails { std.sys.IoError } {
    provide { std.sys.Host } {
        let path = std.sys.Process.self_path()?
        let args: Vec<std.bytes.Bytes> = []
        for arg in [r#"PYTHON_BINARY"#, "-I", "-S", "-X", "utf8", "$path.py"] {
            args.push(std.text.into_bytes(arg.clone()))
        }
        let i = 0u64
        while std.sys.Env.arg_bytes(i) is .Some(value) {
            args.push(move value)
            i += 1
        }
        let opts = std.sys.SpawnOptions.piped()
        opts.stdin = .Inherit
        opts.stdout = .Inherit
        opts.stderr = .Inherit
        opts.own_group = false
        let status = std.sys.run_raw_inherit(std.sys.RawCommand.new(move args), opts)?
        if status == .Code(0) { 0 } else { 1 }
    }
}
""".replace("PYTHON_BINARY", sys.executable), encoding="utf-8")
        binary = root / "fixture.exe"
        subprocess.run(["blood", "build", "-o", binary], cwd=root, check=True, timeout=90)
        return binary.read_bytes()


def write_cli(path, source):
    if not path.exists():
        path.write_bytes(launcher())
        path.chmod(0o700)
    Path(str(path) + ".py").write_text(source, encoding="utf-8")


def cleanup_workspace(temp):
    # Windows keeps the executable locked until the child finishes exiting.
    deadline = time.monotonic() + 5
    while True:
        try:
            temp.cleanup()
            return
        except PermissionError:
            if sys.platform != "win32" or time.monotonic() >= deadline:
                raise
            time.sleep(0.05)
