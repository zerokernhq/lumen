<p align="center">
  <img src="web/logo.svg" width="76" height="76" alt="">
</p>
<h1 align="center">Lumen</h1>
<p align="center">Read code and review changes in your browser. One lightweight executable written in Blood.</p>
<p align="center">
  <a href="https://github.com/zerokernhq/lumen/actions/workflows/ci.yml"><img src="https://github.com/zerokernhq/lumen/actions/workflows/ci.yml/badge.svg" alt="Build and tests"></a>
  <a href="https://github.com/anomalyco/blood/releases/tag/v0.0.26"><img src="https://img.shields.io/badge/Blood-0.0.26-d65d52" alt="Blood 0.0.26"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-383b42" alt="MIT license"></a>
  <a href="#benchmarks"><img src="https://img.shields.io/badge/Linux_x64-2.72_MB-ffcf68" alt="Linux x64 executable size 2.72 MB"></a>
  <img src="https://img.shields.io/badge/Linux_%C2%B7_macOS_%C2%B7_Windows-383b42" alt="Linux, macOS and Windows">
</p>

![Lumen browsing its own Blood source with the file tree and symbol outline open](.github/preview.png)

## Quick start

Install for your account without administrator access. The installer checks the download against a SHA-256 checksum from the signed release.

**Windows x64 · PowerShell**

```powershell
Invoke-RestMethod https://raw.githubusercontent.com/zerokernhq/lumen/main/scripts/install.ps1 | Invoke-Expression
```

**macOS Apple Silicon and Linux x64 · Bash or Zsh**

```sh
(set -o pipefail; curl -fsSL https://raw.githubusercontent.com/zerokernhq/lumen/main/scripts/install.sh | sh) && export PATH="$HOME/.local/bin:$PATH"
```

From any project folder, run `lumen .` to open your browser. Press `Ctrl+C` in the terminal to stop the server. New terminals inherit the command automatically.

<details>
<summary>Offline installation and signature verification</summary>

Download the [release ZIP](https://github.com/zerokernhq/lumen/releases/latest) and the [Windows](scripts/install.ps1) or [Unix](scripts/install.sh) installer into the same folder. From that folder, run `.\install.ps1 -Archive .\lumen-windows-x86_64.zip` in PowerShell or `sh install.sh ./lumen-linux-x86_64.zip` in a shell, substituting `lumen-macos-arm64.zip` on macOS. Open a new terminal afterwards.

The Windows installer adds `%LOCALAPPDATA%\Programs\Lumen` to the user PATH. The Unix installer links `~/.local/bin/lumen` to the version under `~/.local/share/lumen/releases` and updates your shell profile. To run without installing, extract the ZIP and launch `.\lumen.exe` on Windows or run `chmod +x lumen` followed by `./lumen` on Unix.

The [public key](keys/allowed_signers) verifies release signatures. To check a download, get the matching `.sig` file. From a trusted checkout of this repository, run the following in a shell with OpenSSH signing support, replacing the ZIP path for your platform.

```sh
file=~/Downloads/lumen-linux-x86_64.zip
ssh-keygen -Y verify -f keys/allowed_signers -I lumen -n lumen-release -s "$file.sig" < "$file"
```

Check for a good signature from `SHA256:tTwz9+/SbuDHHGCrBjlc1PRFxL1jIxSadNsoo517vLM`. Stop if verification fails. The Lumen signature covers the download. macOS notarization and Windows Authenticode are separate and are not included.

</details>

```sh
lumen                       # Pick a project or paste a review link
lumen .                     # Open the current directory
lumen src/main.blood:42     # Jump to a line
lumen --workbench ~/code    # Browse projects under ~/code
```

Lumen opens your browser on `127.0.0.1:7878` or the next free port. Use `--no-open` for a terminal-only launch and `--port 0` for a system-assigned port.

**Read-only by default.** Other users on your machine can read visible files, including Git-ignored files. Choose a directory you trust them to see. Keep the server off public tunnels.

<details>
<summary>Upgrade or uninstall</summary>

Run the installer again to upgrade. Stop Lumen first. To uninstall on Windows, remove `%LOCALAPPDATA%\Programs\Lumen` and its entry in your user PATH. On macOS or Linux, remove the `~/.local/bin/lumen` link and `~/.local/share/lumen/releases`. Keep the shell profile entry for `~/.local/bin` if other tools use it.

Uninstalling leaves browser notes intact. Export them from **Notes** before clearing site data.

</details>

## Read and review

- **Navigate** with `Ctrl/⌘ P` for files and `Ctrl/⌘ K` to search commands. Use `Alt ←` / `Alt →` for file history and `Alt [` / `Alt ]` for tabs. On phones, open **Menu**.
- **Preview** Markdown with offline Mermaid diagrams, images, CSV and TSV files.
- **Review** public GitHub, GitLab.com, Codeberg and Bitbucket Cloud links or import a patch. Open just the diff by default, or create a detached worktree in a trusted clone.
- **Select code** by dragging, clicking a line number then Shift-clicking another, or tapping two line numbers on a phone. Choose **Copy** or **Note** (`Alt N`).
- **Annotate** source or diff lines. Notes stay in your browser. Use `F8` and `Shift F8` to move between open notes.
- **Share** a selection as offline HTML with up to 5,000 lines per export. Local links open the full file.
- **Inspect Git** with `lumen . --git` in a trusted checkout. Compare branches, browse history or review unpushed commits against the local tracking reference.

<details>
<summary>Find notes after an upgrade or port change</summary>

Notes stay in the browser profile for the project and address, including the port. If the port changed, stop the other server and reopen the original project with its previous port, for example `lumen . --port 7878`. After upgrading from 0.1.3, use **Notes → Restore earlier notes** and check the export before restoring. Existing notes at the same location take priority.

When a source file changes, verify the line before choosing **Use current line**. Export important notes before replacing a project folder.

</details>

<details>
<summary>Language tools and phone access</summary>

Run `lumen . --lsp` in a trusted project. Use `F12` for definitions, `Shift F12` for references and the command menu for hover, callers and diagnostics. Lumen starts the installed language server on demand, including `blood lsp` for Blood files up to 2 MiB. Set `LUMEN_LSP` to override discovery with an absolute executable path. Initialization can take up to 45 seconds. On Windows, use a native `.exe`. Language servers can run project code.

To read from a phone on a trusted network or VPN, run `lumen . --share=192.168.1.10 --no-open` with your computer’s local IPv4 address. Open the entire printed link. Anyone with the key can read the directory. HTTP is unencrypted. Stop the process to revoke access. Editing, Git, agents and language servers are disabled while sharing.

</details>

<details>
<summary>Checkouts, publishing and Git operations</summary>

For reviews that require authentication, use `--pr=URL` with `gh` or `--mr=URL` with `glab`. Run `lumen . --checkout=URL` in a trusted clone whose origin matches the GitHub PR or GitLab.com MR. Lumen checks for revision changes during hosted diff downloads. For checkouts, it fetches missing revisions and reuses a clean detached worktree for that commit. Existing edits are preserved. Use `git worktree list` and `git worktree remove PATH` when finished.

The review panel prepares terminal commands. Each command previews the target and prints a confirmation value. Check the preview before repeating the command with that value.

```sh
lumen --comment URL lumen-notes.json   # Use Export review on the current revision
lumen --approve URL                     # Or --merge, --squash, GitHub --request-changes URL FILE
lumen --push .                          # Current branch to its upstream
lumen --rebase . main                   # Rewrites local commits on a clean branch
```

GitHub receives inline comments. GitLab receives one grouped note identifying the reviewed commit. Push and rebase use your Git configuration and hooks. Resolve rebase conflicts in Git with `git rebase --continue` or `git rebase --abort`.

</details>

<details>
<summary>Editing, local commits and agent suggestions</summary>

`--edit` allows any local client to write files. Add `--git` to stage changes and review the staged snapshot before committing. New files on Unix start with owner-only permissions. Check the staged preview even if the file has since changed on disk.

Lumen reads Git line-ending, attribute, ignore and identity settings. Local commits are unsigned and skip hooks. Use Git directly for signed commits, hooks, filtered files (including Git LFS), local config includes or partial clones.

Open **Notes → Connect a coding agent** to copy the launch command for your platform. Windows requires a native `.exe`. Claude runs in bare mode and needs `ANTHROPIC_API_KEY` in the environment.

```sh
LUMEN_CODEX="$(command -v codex)" lumen . --edit --agent=codex
LUMEN_CLAUDE="$(command -v claude)" lumen . --edit --agent=claude
```

**Ask** sends a note, its path and up to 61 lines (12 KiB) to the configured provider. **Refine** includes up to four follow-ups with suggestion previews. Verify the local checkout matches the review, then use **Apply fix** to save locally. Other local clients can spend your API credits in this mode.

**Batch fixes** sends one open source note per file for up to eight files. Lumen streams progress and lets you accept or discard each suggestion independently. Set `LUMEN_MODEL` to select a model.

For a trusted adapter use `--agent=custom` with an absolute `LUMEN_AGENT` path. Read the UTF-8 prompt from stdin. Its last line contains one JSON context or an array. Return `{"before":"…","after":"…","summary":"…"}` as JSON or an array in input order. Supply adapter credentials through `LUMEN_AGENT_TOKEN`.

</details>

<details>
<summary>File limits and large diffs</summary>

The file tree excludes dot-prefixed names, `dist`, `target`, `node_modules`, `__pycache__` and links. It scans up to 150,000 entries and 64 path components. Regex search checks up to 2,000 files.

Run `--git` from a trusted repository root or linked worktree. Local review flags hidden changes. Check those paths and submodules in Git before merging. Local Git output is limited to 4 MiB per command. Text diffs require UTF-8.

Read UTF-8 files up to 16 MiB and edit files up to 1 MiB. Imported patches support up to 4 MiB and 2,500 files. Large diffs show 240 rows per page with direct jumps. Above 50,000 rows, Lumen skips move detection and character highlighting.

</details>

## Build from source

Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Python 3, Make, Node.js 22 and pnpm 12. Run `make check` on Linux or macOS. For Windows, see the [native build steps](.github/workflows/ci.yml). The [Blood server](src/) embeds the [browser UI](web/) at build time. See the notices for [Blood](licenses/Blood/), [Pele](licenses/Pele.txt) and [Phosphor Icons](licenses/Phosphor.txt).

## Contributing

Fork Lumen and open a pull request against `main` from a branch named `type/short-description`, such as `fix/file-history`. Use `feat`, `fix`, `docs`, `test`, `perf`, `refactor`, `ci`, `chore` or `improve` with a lowercase, hyphenated description.

Use the [PR template](.github/pull_request_template.md) to explain the change, show how to preview it and report local test results or anything skipped. To check a PR from a trusted checkout of `main`, run `gh pr view NUMBER --json headRefName,body | python3 scripts/check_pr.py`.

Before merging, bring the branch up to date with `main`, resolve review threads and get [code owner](.github/CODEOWNERS) approval. The [branch rules](https://github.com/zerokernhq/lumen/rules?ref=refs%2Fheads%2Fmain) require the PR format check and the Linux, macOS and Windows builds. New commits dismiss prior approvals.

## Benchmarks

Thanks to Arpit Bhayani and the [px0](https://github.com/px0-ai/px0) contributors for the [MIT-licensed](https://github.com/px0-ai/px0/blob/38fea03/LICENSE) editor and Go source file used in this comparison.

Time from browser navigation to the first visible line, excluding server startup. Median of nine fresh Chrome 159 contexts per build after one warmup on Linux (Xeon Platinum 8488C).

| Browser editor                                                      | [21 KiB Go file](https://github.com/px0-ai/px0/blob/38fea03/main.go) | 400,000 lines |
| ------------------------------------------------------------------- | -------------------------------------------------------------------: | ------------: |
| Lumen [74d9e13](https://github.com/zerokernhq/lumen/commit/74d9e13) |                                                                79 ms |         79 ms |
| Lumen [01a4d87](https://github.com/zerokernhq/lumen/commit/01a4d87) |                                                                85 ms |         89 ms |
| px0 0.1.21                                                          |                                                               331 ms |        337 ms |
| OpenVSCode Server 1.109.5                                           |                                                             2,812 ms |      4,811 ms |
| code-server 4.151.0                                                 |                                                             3,840 ms |      5,211 ms |

The stripped Linux x64 build of 0.1.4 is about 2.72 MB. Lumen and px0 were measured together. The VS Code servers were measured separately with five runs on the same fixtures. The 15.6 MiB test includes automatically confirming **Open Anyway** on both VS Code servers. The [Lumen and px0 harness](benchmarks/benchmark.cjs) disables Git, agents and LSP for px0.

<details>
<summary>More results and methodology</summary>

### File tree with 5,000 files

Median time to the first visible response in Chrome. Five trials after one warmup with [the interaction benchmark](benchmarks/interaction-benchmark.cjs). Phone results use a 390 × 844 touch viewport.

| View                    | Expand | Collapse | Filter |
| ----------------------- | -----: | -------: | -----: |
| Desktop                 |  46 ms |    45 ms |  21 ms |
| Desktop, reduced motion |  30 ms |    29 ms |  26 ms |
| Phone                   |  49 ms |    47 ms |  23 ms |
| Phone, reduced motion   |  32 ms |    30 ms |  25 ms |

### Desktop editors, terminal editors and coding agents

Five launches after one warmup. Each group has a different finish line. Desktop tests match rendered pixels in Xvfb. Terminal tests detect the first source line in a 150 × 42 terminal.

| Editor               | Interface |   21 KiB | 400,000 lines |
| -------------------- | --------- | -------: | ------------: |
| Mousepad 0.6.1       | Desktop   |   130 ms |        489 ms |
| VSCodium 1.143.17232 | Desktop   | 4,019 ms |      2,529 ms |
| GNU nano 7.2         | Terminal  |     6 ms |        166 ms |
| Vim 9.1              | Terminal  |    31 ms |          E363 |
| Neovim 0.13.0        | Terminal  |    32 ms |          E363 |
| Emacs 29.3           | Terminal  |   216 ms |        248 ms |

VSCodium used plain text for the large file. Vim and Neovim hit a pattern memory limit on repeated comments. Emacs required an automated confirmation. Zed stopped at a GPU warning.

Agent timings end at the first prompt in a fresh profile. HTTP proxy settings pointed to a closed local port. No coding tasks were timed.

| Agent             | First prompt |   Median |
| ----------------- | ------------ | -------: |
| Codex CLI 0.179.0 | Sign in      |   448 ms |
| Gemini CLI 0.74.1 | Trust folder | 2,081 ms |
| OpenCode 1.19.6   | Ask anything | 3,827 ms |
| T3 Code 0.1.18    | Pair browser | 4,717 ms |

### Published macOS benchmarks

Separate studies on Apple silicon, with different workloads and hardware.

| Source                                                                                        | Measurement             | Reported results                                        |
| --------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| [Hyperlane](https://hyperlaneide.com/blog/hyperlane-vs-code-cursor-antigravity-zed-benchmark) | Workbench ready, M5 Max | VS Code 693 ms · Antigravity 1,617 ms · Cursor 2,407 ms |
| [ADEMark](https://ademark.dev/)                                                               | Cold start, M5 Pro      | Claude Desktop 2.49 s · T3 Code 3.13 s · Paseo 4.32 s   |

</details>
