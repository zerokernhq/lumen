#!/bin/sh
set -eu

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root/home with spaces"
mkdir -p "$HOME"
unset ZDOTDIR
case "$(uname -s)" in
    Darwin) SHELL=/bin/zsh; profile="$HOME/.zshrc" ;;
    Linux) SHELL=/bin/bash; profile="$HOME/.bashrc" ;;
esac
export SHELL

printf '%s' '# existing settings' > "$profile"
printf 'broken' > "$root/bad.zip"
if sh scripts/install.sh "$root/bad.zip"; then exit 1; fi
test ! -e "$HOME/.local/bin/lumen"
test "$(cat "$profile")" = '# existing settings'

install_lumen() {
    if [ "$#" -gt 0 ]; then
        sh scripts/install.sh "$1"
    else
        # Exercise the same piped input as the private repository quick start.
        sh < scripts/install.sh
    fi
}
install_lumen "$@"
cp "$profile" "$root/first"
install_lumen "$@"
cmp "$profile" "$root/first"
grep -q '^# existing settings$' "$profile"

# A new interactive shell in a different project must discover the same command.
mkdir "$root/another project"
(
    cd "$root/another project"
    "$SHELL" -ic 'test "$(command -v lumen)" = "$HOME/.local/bin/lumen" && test "$(lumen --version)" = "lumen 0.1.0"'
)
if sh scripts/install.sh "$root/bad.zip"; then exit 1; fi
test "$("$HOME/.local/bin/lumen" --version)" = "lumen 0.1.0"
cmp "$profile" "$root/first"

# Preserve unrelated binaries, even with a valid archive available.
rm "$HOME/.local/bin/lumen"
printf 'unrelated' > "$HOME/.local/bin/lumen"
if install_lumen "$@"; then exit 1; fi
test "$(cat "$HOME/.local/bin/lumen")" = unrelated
