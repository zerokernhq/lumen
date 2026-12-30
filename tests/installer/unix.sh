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
version=v0.1.3
asset="lumen-$platform.zip"
url="https://github.com/zerokernhq/lumen/releases/download/$version/$asset"
if [ "$#" -eq 1 ]; then
    archive=$1
else
    archive="$root/$asset"
    curl -q --proto '=https' --proto-redir '=https' -fsSL \
        "$url" -o "$archive" "$url.sig" -o "$archive.sig"
    ssh-keygen -Y verify -f keys/allowed_signers -I lumen -n lumen-release \
        -s "$archive.sig" < "$archive"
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
    PATH="$root/commands:$PATH" FIXTURE="$1" EXPECTED_URL="$url" \
        sh < scripts/install.sh
}
install_public "$archive"
for notice in LICENSE licenses/*.txt licenses/Blood/*; do
    cmp "$notice" "$HOME/.local/share/lumen/releases/$version/$notice"
done
cp "$profile" "$root/first"
sh scripts/install.sh "$archive"
if [ "$#" -eq 0 ]; then
    installer=scripts/install.sh
    if [ "${GITHUB_EVENT_NAME:-}" = push ] && [ "${GITHUB_REPOSITORY:-}" = zerokernhq/lumen ]; then
        installer="$root/install.sh"
        curl -fsSL "https://raw.githubusercontent.com/zerokernhq/lumen/$GITHUB_SHA/scripts/install.sh" -o "$installer"
        cmp scripts/install.sh "$installer"
    fi
    # Check the quick start in the user's current shell before testing a new shell.
    "$SHELL" -c '
        sh < "$1" && export PATH="$HOME/.local/bin:$PATH" &&
        test "$(command -v lumen)" = "$HOME/.local/bin/lumen" &&
        test "$(lumen --version)" = "lumen ${2#v}"
    ' lumen-install "$installer" "$version"
fi
cmp "$profile" "$root/first"
grep -q '^# existing settings$' "$profile"

# A new interactive shell in a different project must discover the same command.
mkdir "$root/another project"
(
    cd "$root/another project"
    "$SHELL" -ic 'test "$(command -v lumen)" = "$HOME/.local/bin/lumen" && test "$(lumen --version)" = "lumen 0.1.3"'
)
if install_public "$root/bad.zip"; then exit 1; fi
test "$("$HOME/.local/bin/lumen" --version)" = "lumen 0.1.3"
cmp "$profile" "$root/first"

# Preserve unrelated binaries, even with a valid archive available.
rm "$HOME/.local/bin/lumen"
printf 'unrelated' > "$HOME/.local/bin/lumen"
if install_public "$archive"; then exit 1; fi
test "$(cat "$HOME/.local/bin/lumen")" = unrelated
