<div align="center">

<img src="website/public/icon.svg" width="120" height="120" />

# agent-config-sync

### Keep your AI coding setup in sync across **Codex** and **Claude Code**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tests](https://img.shields.io/badge/tests-passing-brightgreen)](https://github.com/B0llerwagen/agent-config-sync)

</div>

You use **Codex** some days and **Claude Code** others. Switching means your skills, MCP
servers, instructions and permission settings drift apart. `agent-config-sync` keeps them
in sync — you launch one terminal tool, see what's out of sync, preview the change, and apply it.

> Fork of [nicepkg/vsync](https://github.com/nicepkg/vsync) (MIT). Adds an **instructions** bridge
> (`CLAUDE.md` ↔ `AGENTS.md`) and a **settings/permissions** mapper that vsync doesn't have, plus a
> fix for Claude's local-scope MCP servers. Full credit for the underlying engine to the vsync authors.

## What it keeps in sync

| | What | Codex ⇄ Claude |
|---|---|---|
| 🧠 | **Skills** — your reusable `SKILL.md` capabilities | ✅ |
| 🔌 | **MCP servers** — tools you've connected (Linear, Supabase, …) | ✅ |
| 📄 | **Instructions** — `AGENTS.md` ↔ `CLAUDE.md` (one source of truth) | ✅ |
| 🔐 | **Settings & permissions** — what the agent may do (sandbox, approvals, web search) | ✅ |
| ⌨️ | **Commands / prompts** — your saved slash-commands | Claude ✓ · Codex partial |

It also works with Cursor and OpenCode. Nothing is touched without showing you a preview first.

## Quick start

Not on npm yet — run it from source:

```bash
git clone https://github.com/B0llerwagen/agent-config-sync
cd agent-config-sync
pnpm install && pnpm build:cli

# launch the guided UI
node cli/dist/index.js
```

That's it — the tool detects Codex and Claude Code, shows you what's in sync vs. what differs,
and walks you through it. No config files to write, no flags to memorize.

## How it works

```
1. Launch        →  it detects your tools and shows a status board:
                       Skills        2 differ
                       MCP servers   3 differ
                       Instructions  in sync
                       Settings      1 differ

2. Choose        →  pick a direction (Codex → Claude or the reverse) and
                    which of the 5 things to sync (everything is preselected).

3. Preview       →  see a colored diff of exactly what will change,
                    including honest warnings where two tools can't map 1:1.

4. Apply         →  confirm, and it writes the changes and shows you a
                    summary of what it did.
```

Prefer the command line / CI? Everything is scriptable too:

```bash
node cli/dist/index.js sync --yes        # apply without prompts
node cli/dist/index.js sync --dry-run    # preview only
```

## Documentation

- **[docs/ADVANCED.md](./docs/ADVANCED.md)** — config file, all CLI commands, sync modes,
  per-tool format/path details, and FAQ.

## Credits & license

MIT. Built on [nicepkg/vsync](https://github.com/nicepkg/vsync) — see [`LICENSE`](./LICENSE).
The instructions bridge and settings mapper are additions in this fork.
