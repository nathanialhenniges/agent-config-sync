# agent-config-sync — Advanced reference

Full reference for power users. For the quick tour see the [README](../README.md).

This is a fork of [nicepkg/vsync](https://github.com/nicepkg/vsync); the underlying CLI is `vsync`
(also exposed as `agent-config-sync`). Examples below use `vsync`.

---

## Configuration: `.vsync.json`

- **Project-level:** `<project>/.vsync.json`
- **User-level (global):** `~/.vsync.json`

```json
{
  "version": "1.0.0",
  "level": "project",
  "source_tool": "claude-code",
  "target_tools": ["codex"],
  "sync_config": {
    "skills": true,
    "mcp": true,
    "instructions": true,
    "settings": true,
    "commands": false
  },
  "use_symlinks_for_skills": false,
  "language": "en"
}
```

| Key | Meaning |
|---|---|
| `source_tool` | Your source of truth (where you edit configs) |
| `target_tools` | Tools that sync **from** the source (must not include `source_tool`) |
| `sync_config` | Which surfaces to sync (see below) |
| `use_symlinks_for_skills` | Symlink skills dirs instead of copying |
| `language` | CLI language: `"en"` or `"zh"` (user-level only) |

### `sync_config` surfaces

| Flag | Surface | Notes |
|---|---|---|
| `skills` | Skills (`SKILL.md` dirs) | all tools |
| `mcp` | MCP servers | all tools |
| `agents` | Subagents | Claude/OpenCode; **not** Codex |
| `commands` | Slash-commands / prompts | Claude/Cursor/OpenCode; **not** Codex |
| `instructions` | `CLAUDE.md` ↔ `AGENTS.md` bridge | **fork addition** |
| `settings` | Permissions / approval / sandbox | **fork addition** |

The interactive UI (just run `vsync`) writes this file for you, so you rarely edit it by hand.

---

## CLI commands

```bash
vsync                       # launch the interactive guided UI (no args)
vsync init   [--user]       # create .vsync.json (interactive)
vsync sync   [--user] [--dry-run] [--prune] [--yes]
vsync plan   [--user]       # show the sync plan without executing
vsync status [--user]       # show sync status
vsync list   [skills|mcp] [--user]
vsync clean  [name] [--user] [--from-source]
vsync import <path> [--user]
```

- `--user` operates on global config (`~/.vsync.json`) and the tools' user-level dirs.
- `--dry-run` previews only. `--yes` skips confirmation (CI). `--prune` enables deletions (below).

---

## Sync modes

**Safe mode (default):** creates and updates, **never deletes**.

```bash
vsync sync
```

**Prune mode:** strict mirror — also **deletes** target items not present in the source.

```bash
vsync sync --prune
```

---

## The two fork additions

### Instructions (`CLAUDE.md` ↔ `AGENTS.md`)
`AGENTS.md` is treated as the canonical single source of truth (it's the Linux-Foundation
standard read natively by Codex). For Claude Code, `CLAUDE.md` is written as a one-line
`@AGENTS.md` import. Strategies: `import` (default), `symlink`, `copy`. The bridge is
non-destructive — it refuses to overwrite a `CLAUDE.md` that holds independent content and
warns instead.

### Settings / permissions
Maps Claude's `permissions` (`allow`/`deny`/`ask`) ↔ Codex's `approval_policy` / `sandbox_mode` /
`[tools] web_search` / per-MCP-tool `approval_mode`, via a shared "posture" model. The mapping is
**lossy by design** and every dropped/approximated rule is reported (e.g. Claude's scoped
`Bash(npm:*)` patterns have no Codex equivalent). Writes are merge-preserving: your Codex
`model`, `personality`, project trust levels, and existing MCP connection config are untouched.

---

## Per-tool paths & formats

**Directory structure:**
| Surface | Claude Code | Cursor | OpenCode | Codex |
|:--|:--|:--|:--|:--|
| Skills | `.claude/skills/` | `.cursor/skills/` | `.opencode/skills/` | `.codex/skills/` |
| Agents | `.claude/agents/` | — | `.opencode/agents/` | — |
| Commands | `.claude/commands/` | `.cursor/commands/` | `.opencode/commands/` | — |
| MCP | `.mcp.json` / `~/.claude.json` | `mcp.json` | `opencode.json(c)` | `config.toml` |
| Instructions | `CLAUDE.md` | — | — | `AGENTS.md` |

**File formats:**
| Aspect | Claude Code | Cursor | OpenCode | Codex |
|:--|:--|:--|:--|:--|
| Format | JSON | JSON | JSONC | TOML |
| MCP field | `mcpServers` | `mcpServers` | `mcp` | `[mcp_servers]` |
| Env var syntax | `${VAR}` | `${env:VAR}` | `{env:VAR}` | env-var refs |

`agent-config-sync` converts between all of these automatically and never expands environment
variables (it preserves the reference syntax).

> **Claude MCP scopes:** Claude stores MCP servers in three places — user/local in `~/.claude.json`
> (incl. per-project under `projects["<path>"].mcpServers`) and project-shared in `.mcp.json`.
> This fork reads the local-scope `projects[...]` entries too, which upstream vsync misses.

---

## FAQ

**Which tool should be the source?** Whichever you trust as your reference. You can switch
direction in the UI, or re-run `vsync init`.

**Will it overwrite my configs?** Safe mode only creates/updates. You always see a preview first.
Use `--prune` for strict mirroring.

**Can it sync both directions?** Each run is source → targets, but the interactive UI lets you flip
direction with one key.

**Is `.vsync.json` safe to commit?** Yes — it holds tool names and preferences, no secrets. Keep MCP
secrets in environment variables / env files.

**Project vs user level?** Project (`.vsync.json`, committed) for team config; user (`~/.vsync.json`)
for your personal global config across all projects.

---

## Development

```bash
pnpm install
pnpm --filter @nicepkg/vsync test       # run tests
pnpm --filter @nicepkg/vsync typecheck
pnpm build:cli                          # bundle to cli/dist/index.js
```
