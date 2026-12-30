<p align="center">
  <img src="web/logo.svg" width="76" height="76" alt="">
</p>
<h1 align="center">Lumen</h1>
<p align="center">Read code and review changes in your browser. One lightweight executable written in Blood.</p>
<p align="center">
  <a href="https://github.com/zerokernhq/lumen/actions/workflows/ci.yml"><img src="https://github.com/zerokernhq/lumen/actions/workflows/ci.yml/badge.svg" alt="Build and tests"></a>
  <a href="https://github.com/anomalyco/blood/releases/tag/v0.0.26"><img src="https://img.shields.io/badge/Blood-0.0.26-d65d52" alt="Blood 0.0.26"></a>
  <a href="#benchmarks"><img src="https://img.shields.io/badge/Linux_x64-1.65_MB-ffcf68" alt="Linux x64 executable size 1.65 MB"></a>
  <img src="https://img.shields.io/badge/Linux_%C2%B7_macOS_%C2%B7_Windows-383b42" alt="Linux, macOS and Windows">
</p>

![Lumen browsing its own Blood source with the file tree and symbol outline open](.github/preview.png)

## Quick start

Download the artifact for your platform from a [successful build](https://github.com/zerokernhq/lumen/actions/workflows/ci.yml?query=branch%3Amain+is%3Asuccess) and unzip it. On Linux and macOS, run `chmod +x lumen` once. On Windows, use `.\lumen.exe`.

```sh
./lumen                       # Pick a project or paste a review link
./lumen .                     # Open the current directory
./lumen src/main.blood:42     # Jump to a line
./lumen --workbench ~/code    # Browse projects under ~/code
```

Lumen opens your browser on `127.0.0.1:7878` or the next free port. Use `--no-open` for a terminal-only launch and `--port 0` for a system-assigned port.

**Read-only by default.** Other users on your machine can read visible files, including Git-ignored files. Choose a directory you trust them to see. Keep the server off public tunnels.

## Read and review

- **Navigate** with `Ctrl/⌘ P` for files and `Ctrl/⌘ K` for commands. On phones, use **Menu**. Pin recent projects and choose from 14 themes.
- **Review** public GitHub, GitLab.com, Codeberg and Bitbucket Cloud links or import a patch. Lumen displays the diff without checking out a branch. Use `--help` for private reviews through `gh` or `glab`.
- **Annotate** a diff line or press `Alt N` in source. Notes stay in your browser. Use `F8` and `Shift F8` to move between open notes.
- **Inspect Git** with `./lumen . --git` in a trusted checkout. Compare branches, browse history or review unpushed commits against the local tracking reference.

<details>
<summary>Editing, local commits and agent suggestions</summary>

`--edit` allows any local client to write files. Add `--git` to stage changes and review the staged snapshot before committing. Local commits are unsigned, skip hooks and require a repository identity. Use Git directly if your workflow requires hooks or signing.

```sh
LUMEN_CODEX="$(command -v codex)" ./lumen . --edit --agent=codex
LUMEN_CLAUDE="$(command -v claude)" ./lumen . --edit --agent=claude
```

**Ask** sends a note, its path and up to 61 lines (12 KiB) to the configured provider. **Refine** includes up to four follow-ups with suggestion previews. Verify the local checkout matches the review, then use **Apply fix** to save locally. Other local clients can spend your API credits in this mode.

</details>

<details>
<summary>File limits and large diffs</summary>

Read UTF-8 files up to 16 MiB and edit files up to 1 MiB. Imported patches support up to 4 MiB and 2,500 files. Large diffs show 240 rows per page with direct jumps. Above 50,000 rows, Lumen skips move detection and character highlighting.

</details>

## Build from source

Install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Python 3 and Make. Run `make check` on Linux or macOS. For Windows, see the [native build steps](.github/workflows/ci.yml). The [Blood server](src/) embeds the [browser UI](web/) at build time. Icons by [Phosphor](licenses/Phosphor.txt).

## Benchmarks

Time from browser navigation to the first visible line, excluding server startup. Medians from five fresh Chrome 159 contexts after one warmup on Linux (Xeon Platinum 8488C).

| Browser editor            | [21 KiB Go file](https://github.com/px0-ai/px0/blob/38fea03/main.go) | 400,000 lines |
| ------------------------- | -------------------------------------------------------------------: | ------------: |
| Lumen                     |                                                                79 ms |         92 ms |
| px0 0.1.21                |                                                               630 ms |        630 ms |
| OpenVSCode Server 1.109.5 |                                                             2,812 ms |      4,811 ms |
| code-server 4.151.0       |                                                             3,840 ms |      5,211 ms |

The stripped Linux x64 build is 1,645,856 bytes. Lumen and px0 were measured together. The VS Code servers were measured separately on the same fixtures. The 15.6 MiB test includes automatically confirming **Open Anyway** on both VS Code servers. The [Lumen and px0 harness](benchmarks/benchmark.cjs) disables Git, agents and LSP for px0.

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
