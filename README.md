<div align="center">

# cc-wrapped-noyrlimit

**Your year in code, beautifully visualized.**

<p>
  <strong>Credit:</strong> Built on top of
  <a href="https://github.com/moddi3/opencode-wrapped">opencode-wrapped</a>
  by moddi3 (<a href="https://x.com/moddi3io">@moddi3io</a>).
</p>
<p>
  Found this useful? Follow <a href="https://x.com/nummanali">@nummanali</a> for more AI tooling!
</p>

Generate a personalized "Spotify Wrapped"-style summary of your [Claude Code](https://claude.ai) usage.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/Bun-%23000000.svg?logo=bun&logoColor=white)](https://bun.sh)

<img src="./assets/images/demo-wrapped.png" alt="Claude Code Wrapped Example" width="600" />

</div>

---

## Installation

### Quick Start

Run directly without installing:

```bash
npx cc-wrapped-noyrlimit # or bunx, or yarn/pnpm dlx
```

### Global Install

```bash
npm install -g cc-wrapped-noyrlimit # or bun/yarn/pnpm
```

Then run anywhere:

```bash
cc-wrapped-noyrlimit
```

## Usage Options

| Option          | Description                                        |
| --------------- | -------------------------------------------------- |
| `--year, -y`    | Generate wrapped for a specific year               |
| `--web, -w`     | Skip the card and open the interactive dashboard   |
| `--help, -h`    | Show help message                                  |
| `--version, -v` | Show version number                                |

## Features

- Sessions, messages, tokens, projects, and streaks
- GitHub-style activity heatmap
- Top models and providers breakdown
- Usage cost (when available)
- Shareable PNG wrapped card and daily token rate chart (tokens/s, 3-day weighted average)
- Inline image display (Ghostty, Kitty, iTerm2, WezTerm, Konsole)
- Auto-copy to clipboard and post-card action menu
- Interactive dashboard in your browser

## Terminal Support

The wrapped image displays natively in terminals that support inline images:

| Terminal                                   | Protocol       | Status                      |
| ------------------------------------------ | -------------- | --------------------------- |
| [Ghostty](https://ghostty.org)             | Kitty Graphics | Full support                |
| [Kitty](https://sw.kovidgoyal.net/kitty/)  | Kitty Graphics | Full support                |
| [WezTerm](https://wezfurlong.org/wezterm/) | Kitty + iTerm2 | Full support                |
| [iTerm2](https://iterm2.com)               | iTerm2 Inline  | Full support                |
| [Konsole](https://konsole.kde.org)         | Kitty Graphics | Full support                |
| Other terminals                            | —              | Image saved to file only    |

## Output

The tool generates:

1. **Terminal Summary** — Quick stats overview in your terminal
2. **PNG Cards** — Shareable wrapped card and daily token rate card (accessible from the post-card action menu)
3. **Clipboard** — Automatically copies the image to your clipboard
4. **Dashboard** — An interactive page in your browser from the action menu (or pass `--web`)

### Interactive dashboard

After the card, the CLI asks whether to open an interactive dashboard; `npx cc-wrapped-noyrlimit --web` skips the card and goes straight there. The dashboard is a single self-contained HTML file, saved to a private folder in your temp directory and opened in your browser. It works offline and loads nothing from the internet. Click a day, week, model or project to filter everything else; shift-click days to pick a range; click a session to see its per-model breakdown. Filters are kept in the URL, so a reload keeps your view.

The page shows activity by day and week, models with token and cost breakdowns, projects, sessions with titles, tools used, and when in the week you work. "Prompts" are messages you typed; "requests" are model responses.

## Data Source

Claude Code Wrapped reads data from your local Claude Code installation:

```
~/.claude/ (stats-cache.json, history.jsonl, transcripts)
```

No data is sent anywhere. Everything is processed locally.

Token pricing for cost estimates checks the local table in `src/pricing-data.ts` first, then falls back lazily to [models.dev](https://models.dev/api.json) and LiteLLM's pricing table when a model is not listed locally.

## Building

### Development

```bash
# Run in development mode with hot reload
bun run dev
```

### Production Build

```bash
# Build for all platforms
bun run build
```

### Releasing

Releases are automated via [semantic-release](https://semantic-release.gitbook.io). Merging PRs with [conventional commits](https://www.conventionalcommits.org) to `main` triggers a release.

## Tech Stack

- **Runtime**: [Bun](https://bun.sh)
- **Image Generation**: [Satori](https://github.com/vercel/satori) + [Resvg](https://github.com/nicolo-ribaudo/resvg-js)
- **CLI UI**: [@clack/prompts](https://github.com/natemoo-re/clack)
- **Font**: IBM Plex Mono

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

Maintainer note: fork-specific release and package history lives in [FORK_NOTES.md](./FORK_NOTES.md).

## License

MIT License - see [LICENSE](LICENSE) for details.

---

<div align="center">

Built for the Claude Code community

Credit: <a href="https://github.com/ryoppippi/ccusage">ccusage</a>

</div>
