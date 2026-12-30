#!/bin/sh
# Run under sh, optionally passing an already downloaded release ZIP.
set -eu

fail() { printf 'Lumen: %s\n' "$*" >&2; exit 1; }

version=v0.1.0
case "$(uname -s)-$(uname -m)" in
    Linux-x86_64)
        platform=linux-x86_64
        digest=65e04e9d46add00b57dc036bf2a98ab94aff8fbec054a9abdf866c7466fe195e ;;
    Darwin-arm64|Darwin-x86_64)
        # An Apple Silicon Mac may be running a translated terminal.
        [ "$(uname -m)" = arm64 ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
            fail 'This build requires Apple Silicon.'
        platform=macos-arm64
        digest=5076f55f1bc215331a87b49e9704779d033a2d80ba4e281473cf5b5728bf793e ;;
    *) fail 'Supported platforms are Linux x64 and macOS on Apple Silicon.' ;;
esac
[ "$#" -le 1 ] || fail 'Expected at most one local ZIP path.'
[ -n "${HOME:-}" ] && [ -d "$HOME" ] || fail 'A user home directory is required.'
bin="$HOME/.local/bin"
releases="$HOME/.local/share/lumen/releases"
dest="$releases/$version"
[ ! -d "$bin/lumen" ] || fail "A directory exists at $bin/lumen"
if [ -L "$bin/lumen" ]; then
    case "$(readlink "$bin/lumen")" in
        "$releases"/v*/lumen) ;;
        *) fail "Another link exists at $bin/lumen" ;;
    esac
elif [ -e "$bin/lumen" ]; then
    fail "Another file exists at $bin/lumen"
fi

umask 077
mkdir -p "$releases"
tmp=$(mktemp -d "$releases/.install.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
archive="$tmp/lumen.zip"
if [ "$#" -eq 1 ]; then
    cp "$1" "$archive"
else
    asset="lumen-$platform.zip"
    status=no-curl
    if command -v curl >/dev/null; then
        status=$(curl -q --proto '=https' --proto-redir '=https' -sSL \
            -o "$tmp/public.zip" -w '%{http_code}' \
            "https://github.com/zerokernhq/lumen/releases/download/$version/$asset") ||
            fail 'Could not download the release.'
    fi
    case "$status" in
        200) mv "$tmp/public.zip" "$archive" ;;
        404|no-curl)
            # GitHub hides private releases from anonymous downloads.
            command -v gh >/dev/null || fail 'Release unavailable. Check curl or sign in with gh auth login for private access.'
            gh release download "$version" -R zerokernhq/lumen -p "$asset" -O "$archive" ;;
        *) fail "Release download failed (HTTP $status)." ;;
    esac
fi

# Pins are taken from the signed release manifest. Verify before extraction.
if command -v sha256sum >/dev/null; then
    hash=$(sha256sum < "$archive")
else
    hash=$(shasum -a 256 < "$archive")
fi
[ "${hash%% *}" = "$digest" ] || fail 'Release checksum mismatch. Nothing installed.'
mkdir "$tmp/app"
if command -v unzip >/dev/null; then
    unzip -q "$archive" -d "$tmp/app"
elif command -v python3 >/dev/null; then
    python3 -I -m zipfile -e "$archive" "$tmp/app"
else
    fail 'Install unzip or Python 3 to extract the release.'
fi
chmod 755 "$tmp/app/lumen"
[ "$("$tmp/app/lumen" --version)" = "lumen ${version#v}" ] || fail 'Could not run this build.'
if [ -e "$dest" ]; then
    [ -x "$dest/lumen" ] || fail "Expected an executable in $dest"
    cmp -s "$tmp/app/lumen" "$dest/lumen" || fail "Unexpected contents in $dest"
else
    mv "$tmp/app" "$dest"
fi
mkdir -p "$bin"
ln -s "$dest/lumen" "$tmp/link"
mv -f "$tmp/link" "$bin/lumen"

# Keep the literal HOME reference so no path is interpreted as shell syntax.
entry='case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac'
add_path() {
    if ! grep -Fqx "$entry" "$1" 2>/dev/null; then
        printf '\n%s\n' "$entry" >> "$1"
    fi
}
case "${SHELL:-sh}" in
    */zsh|zsh) add_path "${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash|bash)
        add_path "$HOME/.bashrc"
        # Bash reads only the first existing login profile.
        for profile in .bash_profile .bash_login .profile; do
            if [ -f "$HOME/$profile" ] || [ "$profile" = .profile ]; then
                add_path "$HOME/$profile"
                break
            fi
        done ;;
    */fish|fish) fish -c 'fish_add_path "$HOME/.local/bin"' ;;
    *) add_path "$HOME/.profile" ;;
esac
printf 'Installed Lumen %s in %s. Run lumen . in your project.\n' "$version" "$bin"
