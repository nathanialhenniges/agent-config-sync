# agent-config-sync — Advanced reference

Full reference for power users. For the quick tour see the [README](../README.md).

The CLI is `acs`. Examples below use `acs`.

---

## Configuration: `.acs.json`

- **Project-level:** `<project>/.acs.json`
- **User-level (global):** `~/.acs.json`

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
  "use_symlinks_for_skills": false
}
```

| Key | Meaning |
|---|---|
| `source_tool` | Your source of truth (where you edit configs) |
| `target_tools` | Tools that sync **from** the source (must not include `source_tool`) |
| `sync_config` | Which surfaces to sync (see below) |
| `use_symlinks_for_skills` | Symlink skills dirs instead of copying |

### `sync_config` surfaces

| Flag | Surface | Notes |
|---|---|---|
| `skills` | Skills (`SKILL.md` dirs) | all tools |
| `mcp` | MCP servers | all tools |
| `agents` | Subagents | Claude/OpenCode; **not** Codex |
| `commands` | Slash-commands / prompts | Claude/Cursor/OpenCode; **not** Codex |
| `instructions` | `CLAUDE.md` ↔ `AGENTS.md` bridge | Claude ↔ Codex |
| `settings` | Permissions / approval / sandbox | Claude ↔ Codex |

The interactive UI (just run `acs`) writes this file for you, so you rarely edit it by hand.

---

## CLI commands

```bash
acs                       # launch the interactive guided UI (no args)
acs init   [--user]       # create .acs.json (interactive)
acs sync   [--user] [--dry-run] [--prune] [--yes]
acs plan   [--user]       # show the sync plan without executing
acs status [--user]       # show sync status
acs doctor [--user] [--fix] # diagnose roots, conflicts, drift; explicit repairs
acs list   [skills|mcp] [--user]
acs clean  [name] [--user] [--from-source]
acs import <path> [--user]
```

- `--user` operates on global config (`~/.acs.json`) and the tools' user-level dirs.
- `--dry-run` previews only. `--yes` skips confirmation (CI). `--prune` enables deletions (below).

---

## Sync modes

**Safe mode (default):** creates and updates, **never deletes**.

```bash
acs sync
```

**Prune mode:** strict mirror — also **deletes ACS-owned target items** not present in the source.

```bash
acs sync --prune
```

Skill deletion requires a manifest v2 placement marked as ACS-owned. Existing v1 name-only
manifest entries and arbitrary target directories are never treated as deletion authority.

---

## Instructions & settings surfaces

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
| Skills (write root) | `.claude/skills/` | `.cursor/skills/` | `.opencode/skills/` | `.agents/skills/` |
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

**Additional targets:**
| Surface | Gemini CLI | VS Code | GitHub Copilot |
|:--|:--|:--|:--|
| MCP | `.gemini/settings.json` (`mcpServers`) | `.vscode/mcp.json` (**`servers`**) | — |
| Instructions | `GEMINI.md` | — | `.github/copilot-instructions.md` |
| Env var syntax | `${VAR}` | `${env:VAR}` | — |

VS Code is the only tool that uses the `servers` key (not `mcpServers`) and a top-level
`inputs` array — both are preserved on write. Gemini stores MCP inside its broader
`settings.json`, so other settings keys are preserved. GitHub Copilot syncs the instruction
file only for now; its CLI MCP (`~/.copilot/mcp-config.json`) is planned.

`agent-config-sync` converts between all of these automatically and never expands environment
variables (it preserves the reference syntax).

### Skill roots, scope, and precedence

Skills are discovered as an inventory of placements rather than from one directory. Each
placement records its tool, scope, root kind, canonical path, symlink status, mutability, and
content hash.

**Claude Code**

- User: `~/.claude/skills`
- Project: `.claude/skills` from the current directory through the repository root
- Inherited user skills are visible at project scope but are not copied into the project
- Enabled local plugin skill roots are inventory-only and namespaced as `plugin:skill`
- Disabled plugins are not scanned

Claude enterprise skills can be delivered through managed configuration with higher precedence.
Claude does not document a portable local directory for those server-managed skill bodies, so ACS
reports locally detectable roots only and does not claim to synchronize account-managed content.

**Codex**

- Canonical user/project root: `.agents/skills`
- Project roots are discovered from the current directory through the repository root
- Legacy compatibility root: `.codex/skills` (readable source, never a default destination)
- Bundled system root: `.codex/skills/.system` (read-only inventory)
- Administrator root: `/etc/codex/skills` when present (read-only inventory)
- `[[skills.config]]` entries with `enabled = false` remain visible as disabled inventory

At user scope, counts distinguish available inventory from managed inventory. At project scope,
the headline count contains project-managed skills only; inherited user inventory is shown
separately.

Child skill-directory symlinks and symlinked roots are supported. Broken links, cycles, support
files escaping the skill directory, aliases, equivalent copies, shadowed candidates, and
same-name content conflicts are surfaced by `acs doctor`.

New Codex writes always target `.agents/skills`. A changed skill found only in legacy
`.codex/skills` is not duplicated implicitly: run `acs doctor --fix` to migrate that placement
explicitly before synchronization. Conflicting canonical and legacy copies are left untouched for
manual resolution.

Every planned skill operation carries the selected source reference and exact destination root and
path. The interactive confirmation preview and executor consume the same prepared plan.

Before writing, every MCP server is validated against its declared transport — `stdio` requires a
`command`, `http`/`sse`/`oauth` require a `url` — and any malformed server is **skipped with a
warning** rather than emitted as a broken entry (e.g. an empty `"name": {}`). Valid servers in the
same run are still synced.

`sse` is a **first-class transport** on the tools that distinguish it natively — VS Code (`type: "sse"`),
Gemini (bare `url` vs `httpUrl`), and Claude Code (`type: "sse"`) — which keep it across a round-trip
instead of collapsing it to `http`. **Codex and OpenCode have no native SSE transport**, so an SSE
server compiled into those uses their remote (`url`) form; round-tripping it back reads as `http`.

Unknown / tool-specific per-server fields you hand-author (e.g. `trust`, `timeout`, `disabled`) are
**preserved across a same-tool round-trip** rather than dropped during normalization. To avoid
polluting other tools' configs, these carried-through fields are **origin-tagged** and only re-emitted
when writing back to the tool they came from — they are not copied into a different target's format,
and they are emitted verbatim (not env-var transformed). OAuth client credentials cannot be expressed
in Claude Code's `.mcp.json`; converging an OAuth server into Claude Code writes it as a plain remote
server and warns that the credentials were not written.

**MCP write contract (merge vs. overwrite).** Writing MCP servers **merges** by default: a target's
own local-only servers are **preserved**, and a server whose name matches a source server is
**clobbered** (source wins). Each sync reports what it kept vs. overwrote (e.g. `cursor MCP servers:
kept 1 existing (linear); overwrote 1 (context7)`). To fully mirror a target — i.e. also remove its
local-only servers — use `acs sync --prune`, which surfaces those deletions in the plan you approve
(acs is plan-first, so it never silently drops a server you didn't see).

> **Claude MCP scopes:** Claude stores MCP servers in three places — user/local in `~/.claude.json`
> (incl. per-project under `projects["<path>"].mcpServers`) and project-shared in `.mcp.json`.
> `acs` reads the local-scope `projects[...]` entries too, which many tools miss.

---

## FAQ

**Which tool should be the source?** Whichever you trust as your reference. You can switch
direction in the UI, or re-run `acs init`.

**Will it overwrite my configs?** Safe mode only creates/updates. You always see a preview first.
Use `--prune` for strict mirroring.

**What if two syncs run at once?** A writing run takes a per-project lock (under
`~/.acs/cache/<hash>/sync.lock`), so a git-hook-triggered sync and a manual one can't interleave and
corrupt the manifest — the second run reports the holder and exits. A crashed run's lock is
auto-reclaimed (dead-PID / age check). Dry-runs are read-only and never lock.

**Can it sync both directions?** Each run is source → targets, but the interactive UI lets you flip
direction with one key.

**Is `.acs.json` safe to commit?** Yes — it holds tool names and preferences, no secrets. Keep MCP
secrets in environment variables / env files.

**Project vs user level?** Project (`.acs.json`, committed) for team config; user (`~/.acs.json`)
for your personal global config across all projects.

**Can I gate CI on config drift?** Yes — `acs status --json` prints a machine-readable report
(`inSync`, a `summary`, and per-tool `create`/`update`/`delete` lists) on stdout, and
`acs status --exit-code` exits `1` when any target is out of sync (`0` when clean). Combine them:
`acs status --json --exit-code | jq .summary` fails the job and shows what drifted. `--json`
suppresses spinners so stdout stays pure JSON.

**Can I review a plan, then apply exactly that?** Yes — `acs plan --json > plan.json` exports the
computed plan, and `acs sync --plan-file plan.json` replays *exactly* those operations without
recomputing the diff. If the source changed since the plan was captured, acs refuses (a stale-plan
guard) unless you pass `--force`. Great for approve-then-apply CI workflows.

**Can I sync only some items?** Add a `filters` block to `.acs.json` with per-surface `include` /
`exclude` name globs (`*` and `?` wildcards). Items not matching `include` (when set), or matching
`exclude`, are **neither synced nor pruned** — acs leaves them alone. Applied on every entry point
(plan / sync / status):

```jsonc
{
  "filters": {
    "skills":   { "include": ["team-*"] },     // only sync team-* skills
    "commands": { "exclude": ["*-wip", "scratch"] } // never sync/prune these
  }
}
```

**How are multiple targets synced?** Concurrently. Each target backs up, syncs, and rolls back
**independently**, so one target's failure never aborts the others and **every** failure is
reported (not just the first).

---

## Development

```bash
pnpm install
pnpm --filter acs test       # run tests
pnpm --filter acs typecheck
pnpm build:cli                          # bundle to cli/dist/index.js
```
