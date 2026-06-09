<div align="center">

<img src="website/public/icon.png" width="120" height="120" alt="acs logo" />

# acs — agent-config-sync

### One config, every AI coding tool. Keep your skills, MCP servers, agents, commands, instructions & permissions in sync across Claude Code, Cursor, Codex, OpenCode, Gemini CLI, VS Code & GitHub Copilot.

[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)
[![Tests](https://img.shields.io/badge/tests-passing-brightgreen)](https://github.com/B0llerwagen/agent-config-sync/actions)
[![Node](https://img.shields.io/badge/node-%E2%89%A524-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

</div>

<p align="center">
  <img src="assets/demo.svg" alt="acs in action — plan, sync, doctor" width="820" />
</p>

## Why acs?

Every AI coding tool keeps its config in a **different place and format**: Claude Code's `.mcp.json`, Codex's `config.toml`, Cursor's `.cursor/mcp.json`, OpenCode's `opencode.json`, VS Code's `.vscode/mcp.json` (which uses `servers`, not `mcpServers`), Gemini's `.gemini/settings.json`… and the env-var syntax differs in each (`${VAR}` vs `${env:VAR}` vs `{env:VAR}`). Switch tools and your setup silently **drifts apart**.

**acs is the single source of truth.** Pick one tool as the source, and acs *compiles* your config into every other tool's native format — with a **diff-based plan you approve before anything is written**. It's a config compiler, not a dumb file copier.

## ✨ Highlights

- 🔌 **7 tools, 6 surfaces** — Claude Code, Cursor, Codex, OpenCode, Gemini CLI, VS Code, GitHub Copilot
- 🧭 **Diff-based, never blind** — every run shows a colored plan; nothing changes until you say so
- 🔁 **Any direction** — use any tool as the source, flip direction in the UI, or converge across tools
- 🧬 **Format-aware compiler** — JSON ↔ TOML ↔ JSONC, with per-tool env-var syntax conversion (secrets are *referenced*, never expanded)
- 🩺 **`acs doctor`** — diagnose drift, capability mismatches, and broken symlinks (CI-safe exit code)
- 🧱 **Monorepo-aware** — replicate your instructions into every `packages/*` module
- 🧰 **Skill catalog** — `acs skill suggest` / `install` from a pluggable catalog
- 🔒 **Safe by default** — atomic writes, automatic backup + rollback, never deletes unless you opt into `--prune`

## 🚀 Quick start

> Not published to npm — run it from source (it's a pnpm monorepo).

```bash
git clone https://github.com/B0llerwagen/agent-config-sync
cd agent-config-sync
pnpm install && pnpm build:cli

# put the `acs` command on your PATH (one-time)
cd cli && npm link && cd ..

# launch the guided dashboard — detects your tools, shows what's out of sync
acs
```

> Don't want a global command? Skip `npm link` and run **`node cli/dist/index.js`** anywhere the examples below say `acs` — it's the same binary.

The interactive UI detects your installed tools, shows a status board, lets you pick a direction and surfaces, previews a colored diff, and applies on confirmation — no config files to hand-write.

## 🧩 What it keeps in sync

| | Surface | Notes |
|---|---|---|
| 🧠 | **Skills** | reusable `SKILL.md` capabilities (optional zero-copy symlinks) |
| 🔌 | **MCP servers** | compiled to each tool's format + env-var syntax (stdio / HTTP / OAuth) |
| 🤖 | **Agents** | named subagents with custom behavior |
| ⌨️ | **Commands** | slash-commands / prompts |
| 📄 | **Instructions** | `CLAUDE.md` ↔ `AGENTS.md` bridge (import / symlink / copy), non-destructive |
| 🔐 | **Settings & permissions** | Claude `permissions` ↔ Codex `approval_policy` / `sandbox_mode` (posture-mapped, with honest lossy-conversion warnings) |

### Tool × surface support

| Tool | Skills | MCP | Agents | Commands | Instructions | Settings |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| **Claude Code** *(source · target)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Codex** *(source · target)* | ✅ | ✅ | — | — | ✅ | ✅ |
| **Cursor** *(target)* | ✅ | ✅ | — | ✅ | — | — |
| **OpenCode** *(target)* | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| **Gemini CLI** *(target)* | — | ✅ | — | — | ✅ | — |
| **VS Code** *(target)* | — | ✅ | — | — | — | — |
| **GitHub Copilot** *(target)* | — | — | — | — | ✅ | — |

acs only writes the surfaces a tool actually understands — unsupported ones are skipped (and `acs doctor` warns you).

## 📟 Commands

| Command | What it does |
|---|---|
| `acs` | Launch the guided interactive dashboard |
| `acs init` | Detect tools & create `.acs.json` |
| `acs sync` | Sync source → targets · `--dry-run` `--prune` `--yes` `--force` · `--plan-file <p>` (replay a saved plan) |
| `acs plan` | Show the diff/plan without applying · `--json` (export a replayable plan) |
| `acs status` | Sync status + drift per tool · `--json` `--exit-code` (CI drift gate) |
| `acs list [skills\|mcp]` | List synced items |
| `acs import <path>` | Import config from another project |
| `acs clean <name>` | Remove a synced item from targets |
| `acs doctor` | Diagnose config, capability mismatches, drift & broken symlinks · `--fix` (repair drift + symlinks) |
| `acs hooks` | Install git hooks to auto-sync on pull/checkout |
| `acs skill` | Browse / `suggest` / `install` skills from a catalog |

Add `--user` to operate on your global `~/.acs.json` and the tools' user-level configs.

## 📋 Examples

The zero-config way is just `acs` — the dashboard above detects your tools and walks you through it. The subcommands below are the **scriptable / CI** path; they read a `.acs.json` you create once with `acs init` (or by applying once in the UI).

**Preview what would change** — `acs plan`:

```text
📋 Sync Plan
────────────────────────────────────────────────────────────
cursor:
  CREATE:
    • mcp/context7    Reason: Item not in target
gemini:
  CREATE:
    • mcp/context7    Reason: Item not in target
vscode:
  CREATE:
    • mcp/context7    Reason: Item not in target
────────────────────────────────────────────────────────────
```

**Apply it** — `acs sync --yes`:

```text
✅ cursor:  Created 1  Updated 0  Deleted 0
✅ gemini:  Created 1  Updated 0  Deleted 0
✅ vscode:  Created 1  Updated 0  Deleted 0
✅ Sync completed successfully!

🧩 Extra surfaces:
   ✓ instructions → gemini: wrote GEMINI.md
   - instructions → cursor: skipped (cursor does not support instruction files)
```

The one `context7` MCP server defined in Claude Code's `.mcp.json` lands as `mcpServers` in `.gemini/settings.json`, as `servers` in `.vscode/mcp.json`, and as `mcpServers` in `.cursor/mcp.json` — each with that tool's env-var syntax, never expanding `${CONTEXT7_KEY}`.

**Check the health of your setup** — `acs doctor` (exits non-zero on errors, so it works as a CI gate):

```text
acs doctor

Configuration
  ✓ .acs.json found and valid
  ✓ source: claude-code → targets: cursor, gemini, vscode
Capabilities
  ⚠ cursor does not support 'instructions' (enabled in sync_config) — it will be skipped
Drift (vs source)
  ✓ gemini: in sync
Symlinks
  ✓ no broken skill symlinks
```

## ⚙️ How it works

```
Source tool ─▶ Normalize ─▶ Diff (vs target + manifest) ─▶ Plan ─▶ Compile ─▶ Atomic write ─▶ Update manifest
```

acs reads your source tool into a normalized model (skills, MCP, agents, commands, instructions, settings), hashes each item, diffs it against the target **and** a cached manifest (so it detects items you edited by hand), shows you the plan, then compiles to each tool's native format and writes atomically (temp file → fsync → rename) with a backup it can roll back on failure.

Full reference — config file, every flag, per-tool paths/formats, sync modes, and FAQ — is in **[docs/ADVANCED.md](./docs/ADVANCED.md)**.

## 🔍 Good to know

- **It writes to your real tool config files.** Writes are atomic, every replaced file is backed up (`.acs-backup-*`) and auto-restored on failure, **safe mode never deletes** (only `--prune` does), and the instruction bridge refuses to clobber a `CLAUDE.md` that holds independent content.
- **Secrets stay references.** Env-var placeholders are converted between tools, never expanded — keep secrets in your environment / `.env`.
- **`.acs.json` is safe to commit** — it holds tool names and preferences, no secrets.
- **Not on npm yet** — run from source as above.

## 🤝 Contributing

Issues and PRs welcome. The CLI lives in `cli/` (TypeScript, Vitest); run `pnpm --filter acs test` and `pnpm --filter acs typecheck`. See [docs/ADVANCED.md](./docs/ADVANCED.md) for architecture and config-format details.

## 📄 License

MIT — see [`LICENSE`](./LICENSE) for full copyright and attribution.
