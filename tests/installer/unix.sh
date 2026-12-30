#!/bin/sh
set -eu

root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root/home with spaces"
mkdir -p "$HOME"
unset ZDOTDIR
case "$(uname -s)" in
    Darwin) platform=macos-arm64; SHELL=/bin/zsh; profile="$HOME/.zshrc" ;;
    Linux) platform=linux-x86_64; SHELL=/bin/bash; profile="$HOME/.bashrc" ;;
esac
export SHELL

printf '%s' '# existing settings' > "$profile"
printf 'broken' > "$root/bad.zip"
if sh scripts/install.sh "$root/bad.zip"; then exit 1; fi
test ! -e "$HOME/.local/bin/lumen"
test "$(cat "$profile")" = '# existing settings'

# Serve a real release ZIP at the expected URL without relying on GitHub CLI.
version=v0.1.2
asset="lumen-$platform.zip"
if [ "$#" -eq 1 ]; then
    archive=$1
else
    archive="$root/$asset"
    gh release download "$version" -R zerokernhq/lumen -p "$asset" -O "$archive"
fi
mkdir "$root/commands"
cat > "$root/commands/curl" <<'STUB'
#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in
        -o) output=$2; shift ;;
        https://*) test "$1" = "$EXPECTED_URL"; url=$1 ;;
    esac
    shift
done
test -n "$url"
cp "$FIXTURE" "$output"
printf '200'
STUB
printf '%s\n' '#!/bin/sh' 'exit 42' > "$root/commands/gh"
chmod +x "$root/commands/"*
install_public() {
    PATH="$root/commands:$PATH" FIXTURE="$1" \
        EXPECTED_URL="https://github.com/zerokernhq/lumen/releases/download/$version/$asset" \
        sh < scripts/install.sh
}
install_public "$archive"
for notice in LICENSE licenses/*.txt licenses/Blood/*; do
    cmp "$notice" "$HOME/.local/share/lumen/releases/$version/$notice"
done
cp "$profile" "$root/first"
if [ "$#" -eq 1 ]; then
    sh scripts/install.sh "$archive"
else
    # Exercise the live release URL and the authenticated fallback.
    sh < scripts/install.sh
fi
cmp "$profile" "$root/first"
grep -q '^# existing settings$' "$profile"

# A new interactive shell in a different project must discover the same command.
mkdir "$root/another project"
(
    cd "$root/another project"
    "$SHELL" -ic 'test "$(command -v lumen)" = "$HOME/.local/bin/lumen" && test "$(lumen --version)" = "lumen 0.1.2"'
)
if install_public "$root/bad.zip"; then exit 1; fi
test "$("$HOME/.local/bin/lumen" --version)" = "lumen 0.1.2"
cmp "$profile" "$root/first"

# Preserve unrelated binaries, even with a valid archive available.
rm "$HOME/.local/bin/lumen"
printf 'unrelated' > "$HOME/.local/bin/lumen"
if install_public "$archive"; then exit 1; fi
test "$(cat "$HOME/.local/bin/lumen")" = unrelated
