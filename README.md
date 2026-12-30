# Lumen

A local code reader with a Blood server and a browser UI. Search files and review GitHub PRs, GitLab MRs or local patches. Notes are private to your browser by default.

## Run

```sh
./lumen ./project 7878
```

Open [127.0.0.1:7878](http://127.0.0.1:7878) and choose **Review → Open link**. Tap the same tool again to close it. Use **Menu**, **Ctrl K** or **⌘K** for commands.

Use `lumen.exe` on Windows. To build on Linux or macOS, install [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Python 3 and Make, then run `make check`.

**Read-only by default.** Other local users can read files, including Git-ignored files. Reserve `--git` and `--edit` for trusted machines and checkouts. See `--help` for private reviews with `gh` or `glab`.

## Line comments

Use **Alt N** in source or select a diff line number. **F8** and **Shift F8** move between open notes in a file. **Ctrl Enter** or **⌘ Enter** saves privately.

Large diffs show 240 rows per page. Enter a page number or jump to the end. Above 50,000 rows, move detection and character highlighting turn off.

For suggestions, configure a trusted [Codex](https://developers.openai.com/codex/cli/) or [Claude Code](https://code.claude.com/docs/en/cli-reference) CLI and its credentials. Use an absolute executable path.

```sh
LUMEN_CODEX="$(command -v codex)" ./lumen ./project 7878 --edit --agent=codex
# For Claude Code, use LUMEN_CLAUDE and --agent=claude
```

**Ask** shares the comment, path and up to 61 local lines (12 KiB) with the provider. Check the matching checkout for PRs and MRs. **Apply fix** saves locally after review. No comments are posted upstream.

Keep this mode off shared machines and tunnels. Other local clients can edit files and spend your API credits. Suggestions require a UTF-8 file up to 1 MiB.

## Benchmarks

Time from browser navigation to the first visible line, excluding server startup. Medians from five fresh Chrome 159 contexts after one warmup on Linux (Xeon Platinum 8488C).

| Browser editor            | [21 KiB Go file](https://github.com/px0-ai/px0/blob/38fea03/main.go) | 400,000 lines |
| ------------------------- | -------------------------------------------------------------------: | ------------: |
| Lumen                     |                                                                81 ms |         92 ms |
| px0 0.1.21                |                                                               333 ms |        325 ms |
| OpenVSCode Server 1.109.5 |                                                             2,812 ms |      4,811 ms |
| code-server 4.151.0       |                                                             3,840 ms |      5,211 ms |

The 15.6 MiB test includes automatically confirming **Open Anyway** on both VS Code servers. The [Lumen and px0 harness](benchmarks/benchmark.cjs) disables Git, agents and LSP for px0.

<details>
<summary>File tree with 5,000 files</summary>

Median time to the first visible response in Chrome. Five trials after one warmup with [the interaction benchmark](benchmarks/interaction-benchmark.cjs). Phone results use a 390 × 844 touch viewport.

| View                    | Expand | Collapse | Filter |
| ----------------------- | -----: | -------: | -----: |
| Desktop                 |  46 ms |    45 ms |  21 ms |
| Desktop, reduced motion |  30 ms |    29 ms |  26 ms |
| Phone                   |  49 ms |    47 ms |  23 ms |
| Phone, reduced motion   |  32 ms |    30 ms |  25 ms |

</details>

<details>
<summary>Desktop editors, terminal editors and coding agents</summary>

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

</details>

<details>
<summary>Published macOS benchmarks</summary>

Separate studies on Apple silicon, with different workloads and hardware.

| Source                                                                                        | Measurement             | Reported results                                        |
| --------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| [Hyperlane](https://hyperlaneide.com/blog/hyperlane-vs-code-cursor-antigravity-zed-benchmark) | Workbench ready, M5 Max | VS Code 693 ms · Antigravity 1,617 ms · Cursor 2,407 ms |
| [ADEMark](https://ademark.dev/)                                                               | Cold start, M5 Pro      | Claude Desktop 2.49 s · T3 Code 3.13 s · Paseo 4.32 s   |

</details>
