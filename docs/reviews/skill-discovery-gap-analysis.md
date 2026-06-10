# Skill Discovery and Diff Gap Analysis

**Status:** Implemented on `feat/skill-discovery-reconciliation`
**Date:** 2026-06-10
**Observed version:** `acs 1.9.0`
**Primary scenario:** Running bare `acs` from `/Users/am`

## Purpose

This document explains why the interactive ACS overview reports:

```text
Skills   claude-code 0  ·  codex 7  ·  cursor 0  ·  gemini —
only in codex (7)
```

while the installed tools expose substantially more skills:

- Claude Code: 8 user-level skills in `~/.claude/skills`.
- Codex: 29 global skills across system, shared user, and legacy user roots.
- Both tools also have project-local skills in some repositories.

The immediate output is reproducible from the current implementation. ACS is
not currently computing "skills available to each tool." It is computing
"physical, non-hidden child directories in one adapter-selected directory."
Those are different concepts.

This review documents:

1. The exact observed filesystem state and expected counts.
2. The implementation path that produces `0` and `7`.
3. The mismatch between the ACS model and current tool discovery semantics.
4. Adjacent diff, preview, prune, and convergence risks.
5. A proposed target architecture.
6. A phased TDD implementation plan and acceptance criteria.

## Executive Summary

There are two direct causes:

1. **Claude Code reports zero because all eight user skills are child
   symlinks.** The shared ACS directory reader accepts only
   `Dirent.isDirectory()`. A symlink to a directory is a symlink Dirent, so it
   is silently skipped.
2. **Codex reports seven because ACS scans only `~/.codex/skills`.** It does
   not scan the canonical shared user root `~/.agents/skills`, repository
   `.agents/skills` roots, administrator roots, or bundled system skills. It
   also deliberately skips `.system` because hidden directories are ignored.

The exact current result follows from those rules:

| Tool | ACS root from `/Users/am` | Entries ACS accepts | Reported |
|---|---|---:|---:|
| Claude Code | `/Users/am/.claude/skills` | 0 physical directories; 8 symlinks skipped | 0 |
| Codex | `/Users/am/.codex/skills` | 7 physical non-hidden directories; `.system` skipped | 7 |

The problem is deeper than the child-symlink filter:

- The adapter API assumes one skills root per tool and scope.
- The `Skill` model has no origin, scope, precedence, mutability, or symlink
  provenance.
- The overview reduces skills to names before diffing.
- Manifest identity is only `skill/<name>`.
- Discovery roots are also implicitly treated as write destinations.
- Bare `acs` from `$HOME` labels global paths as "project scope."
- System, plugin, inherited, legacy, and user-managed skills cannot be
  distinguished.

Changing the scanner to follow symlinks would correct Claude's `0`, but it
would not correct Codex discovery, project/user separation, duplicate
handling, write routing, pruning safety, or the overview semantics.

## Investigation Method

The investigation combined:

- Direct filesystem inspection of installed skill roots.
- Static tracing from the interactive entry point through adapters, overview,
  diff, preview, execution, and manifest code.
- Targeted adapter/UI tests.
- Four parallel codebase and filesystem reviews.
- Current official Claude Code and Codex skill documentation.
- Current OpenAI Codex loader source for root and symlink behavior.

No implementation changes were made as part of the investigation itself.

## Implementation Outcome

The remediation was subsequently implemented with TDD:

- Symlink-aware, containment-safe multi-root discovery with origin metadata.
- Claude user/project/enabled-plugin inventory and Codex shared/legacy/system/
  administrator inventory.
- Available, managed, read-only, legacy, inherited, disabled, alias,
  equivalent, shadowed, and conflict classifications.
- Scope-aware, content-aware overview output with complete directional lists.
- Origin-qualified prepared plans reused by preview and execution.
- Conflict-safe source reads and convergence.
- Canonical Codex `.agents/skills` writes and explicit `acs doctor --fix`
  legacy migration.
- Manifest v2 placement ownership with v1 read compatibility and
  ownership-required skill pruning.
- Skill-root and scanner diagnostics in `acs doctor`.

Claude documents enterprise skills as managed configuration with highest
precedence but does not publish a portable local directory for the
server-managed skill bodies. ACS therefore reports locally detectable roots
and does not treat account-managed enterprise content as a writable placement.

## Reproduction

### Runtime and checkout

At the time of this review:

```text
/opt/homebrew/bin/acs
acs 1.9.0
checkout package version 1.9.0
```

The installed executable and checkout therefore match. This is not explained
by running an older installed release.

### User-level filesystem reality

#### Claude Code

`~/.claude/skills` contains eight immediate entries:

```text
grill-me
handoff
improve-codebase-architecture
tdd
to-issues
to-prd
what-to-test
write-a-skill
```

All eight are symlinks into `~/.agents/skills`. Each target contains a readable
`SKILL.md`.

Expected active user count for Claude Code: **8**.

#### Shared user skills

`~/.agents/skills` contains 17 physical skill directories:

```text
design-an-interface
grill-me
handoff
improve-codebase-architecture
kiwigrid-session-handoff
kiwigrid-session-start
prd-to-issues
prd-to-plan
recommendation-uc-business-value-scorer
recommendation-uc-ideator
recommendation-uc-user-evaluator
request-refactor-plan
tdd
to-issues
to-prd
what-to-test
write-a-skill
```

Current Codex discovery includes this user root.

#### Codex legacy user skills

`~/.codex/skills` contains seven non-hidden user-installed directories:

```text
check-hallucination
excalidraw-diagram-generator
find-skills
review-draft
review-prompt-builder
write-a-prd
write-scoping-review
```

Codex continues to discover this root for backwards compatibility, although
current documentation recommends `.agents/skills`.

#### Codex bundled system skills

`~/.codex/skills/.system` contains five bundled skills:

```text
imagegen
openai-docs
plugin-creator
skill-creator
skill-installer
```

These should be visible in an installed/available inventory, but they must not
be treated as ordinary writable skills or proposed for automatic copying.

### Expected counts

There are several valid counts depending on the question being asked. ACS
currently does not name which question its count answers.

| View | Claude Code | Codex | Notes |
|---|---:|---:|---|
| Available global inventory | 8 | 29 | Codex includes 5 bundled system skills |
| User-managed global inventory | 8 | 24 | Codex excludes 5 read-only system skills |
| Physical unique user skill directories | 17 shared + 7 legacy | 24 | Claude aliases 8 of the shared directories |
| Current ACS output | 0 | 7 | One root, physical child directories only |

For a user-managed global comparison by logical name:

- Shared by Claude and Codex: **8**
- Only available to Codex among user-managed roots: **16**
- Only available to Claude: **0**
- Additional Codex system-only inventory: **5**

The current output is missing:

- 8 Claude symlinked entries.
- 17 Codex shared user entries.
- 5 Codex system entries.

### Project-local examples

The defect also creates false project diffs.

`~/ccusage` contains:

- `.claude/skills`: 3 physical skill directories.
- `.agents/skills`: 3 symlinks to the same Claude skill directories.

Both tools expose the same three project skills:

```text
bun-cpu-profile
byethrow
use-gunshi-cli
```

ACS can read the Claude root but has no Codex `.agents/skills` root. It can
therefore report project drift where the tools are actually aligned.

Other inspected project roots include:

| Project | Root | Valid skills |
|---|---|---:|
| `agent-config-sync` | `.claude/skills` | 5 |
| `bike-assistant-pwa` | `.claude/skills` | 7 |
| `scoping-review` | `.claude/skills` | 1 symlinked child |
| `upstream-vsync` | `.claude/skills` | 5 |

The `scoping-review` project reproduces the same child-symlink failure at
project scope.

## Current Implementation Walkthrough

### 1. Bare interactive scope selection

`cli/src/ui/run.ts` sets:

```ts
const level: ConfigLevel = opts.user ? "user" : "project";
const projectDir = opts.user ? (process.env.HOME ?? cwd()) : cwd();
```

Therefore bare `acs` from `/Users/am` means:

```text
level      = project
projectDir = /Users/am
```

ACS then resolves `.claude`, `.codex`, `.cursor`, and `.gemini` beneath the
home directory and labels them project-scoped. Physically, these are the
tools' global configuration locations.

This produces a semantic contradiction:

- The UI says "project scope."
- The paths are global user paths because the current directory is `$HOME`.
- No repository root is resolved.
- Bare interactive startup does not first use `.acs.json` to establish a
  configured scope.

### 2. Tool detection

Tool detection checks adapter detection markers relative to `projectDir`.

From `$HOME`, global configuration directories are interpreted as evidence
that each tool exists in the "project." Inside a repository, a globally
installed tool may not be detected unless that repository contains the
adapter's local marker.

Tool installation and project-surface presence are separate facts and should
not share one boolean.

### 3. One skills root per adapter

`BaseAdapter.readSkills()` reads only:

```ts
this.getSkillsDir()
```

The default path resolver derives that directory from one adapter
configuration directory.

Examples:

```text
Claude Code: .claude/skills
Codex:       .codex/skills
Cursor:      .cursor/skills
```

The contract cannot express:

- Multiple active roots.
- User roots inherited in project sessions.
- Repository ancestor roots.
- System or administrator roots.
- Plugin roots.
- Legacy compatibility roots.
- Root precedence.
- Read-only versus writable roots.

### 4. Child symlink rejection

The decisive filter is in `cli/src/adapters/base.ts`:

```ts
const entries = await readdir(itemsDir, { withFileTypes: true });

for (const entry of entries) {
  if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
}
```

Important distinction:

- If the whole skills root is a symlink, `readdir(root)` follows it and child
  physical directories can be read.
- If an individual skill entry is a symlink to a directory,
  `entry.isDirectory()` is false and ACS skips it.

Existing tests cover a symlinked root during write/delete behavior. They
explicitly assume reads already work, but they do not test individual
symlinked skill entries. The production installation demonstrates that this
assumption is false.

### 5. Hidden directory rejection

The same filter skips all dot directories. For Codex, this excludes
`~/.codex/skills/.system`.

Skipping system skills from synchronization may be correct. Silently omitting
them from an inventory count is not necessarily correct. Discovery,
presentation, and synchronization eligibility need separate classifications.

### 6. Codex root mismatch

`CodexAdapter.getConfigDir()` returns `.codex` and inherits the default
`.codex/skills` path.

It does not model current Codex roots:

- `$HOME/.agents/skills`
- `$CWD/.agents/skills`
- `.agents/skills` on ancestors from the current directory to repository root
- `/etc/codex/skills`
- bundled system skills
- legacy `$CODEX_HOME/skills`

The implementation and tests explicitly encode `.codex/skills` as the only
Codex read and write location.

### 7. Lossy overview projection

The overview reads each collection and immediately reduces it:

```ts
(await read(adapter)).map((i) => i.name).sort()
```

Hashes, origin paths, scopes, mutability, aliases, and precedence are discarded
before comparison.

Consequences:

- Same name and different content appears synchronized.
- Duplicate names from multiple roots cannot be represented.
- A system skill and user skill with the same name collapse conceptually.
- The UI cannot explain where a skill came from.

### 8. Misleading `onlyIn` calculation

The overview computes the intersection shared by every supported tool. For
each tool, it then lists all names outside that global intersection.

With three tools:

```text
Claude: skill-a
Codex:  skill-a
Cursor: empty
```

`skill-a` is displayed under both "only in Claude" and "only in Codex," even
though it exists in two tools. The label really means:

> Present here but absent from at least one other supported tool.

That is not the ordinary meaning of "only in."

The UI needs directional concepts:

- Missing from a specific tool.
- Extra in a specific managed scope.
- Content differs.
- Present in multiple but not all tools.
- Read-only/informational.

### 9. Hard display ceiling

Even after discovery is corrected, the opening overview still cannot show an
arbitrarily large skill difference. `cli/src/ui/overview.ts` defines:

```ts
const MAX_ITEMS = 24;
```

Each expanded `only in` list is truncated to that limit. The current seven
Codex entries do not hit the ceiling, so this is not the cause of the reported
`7`. It will, however, hide part of the expected 16 or 21-entry difference as
installations grow, and it directly conflicts with using the overview as a
complete audit.

The UI should either:

- Render the full list with paging/scrolling.
- Show the first page plus an explicit `and N more` control.
- Keep the overview summarized and provide a complete detail view/export.

Silent truncation is not acceptable for a synchronization plan.

### 10. Manifest identity cannot represent placements

Manifest entries are keyed by:

```text
skill/<name>
```

The model stores name, hash, timestamp, and per-target status, but not:

- Source root.
- Destination root.
- Scope.
- Physical or canonical path.
- Symlink provenance.
- ACS ownership of a placement.
- Same-name candidates.

If two roots contain the same skill name, one manifest key cannot represent
both placements or a shadowing relationship.

### 11. Discovery paths implicitly become write paths

The same adapter root abstraction is used for reads, writes, and deletes.

That is unsafe for layered discovery. A root can be:

- Visible but read-only.
- Inherited but not a destination for the selected scope.
- Legacy and readable, but not preferred for new writes.
- Plugin-managed.
- System-managed.

Discovery must not automatically authorize mutation.

## Official Tool Semantics

### Claude Code

Current Claude Code documentation defines skill locations including:

- Personal: `~/.claude/skills/<skill-name>/SKILL.md`
- Project: `.claude/skills/<skill-name>/SKILL.md`
- Plugin-provided skill directories
- Enterprise-managed locations

Claude Code follows symlinked skill directories and scans their target
contents. It also supports project discovery behavior relevant to nested
working directories.

Source:
[Claude Code skills documentation](https://code.claude.com/docs/en/skills)

### Codex

Current Codex documentation defines:

- Repository roots in `.agents/skills`, including ancestors from the current
  directory to repository root.
- User root `$HOME/.agents/skills`.
- Administrator root `/etc/codex/skills`.
- Bundled system skills.
- Symlinked skill directories.
- Legacy `~/.codex/skills` discovery for backwards compatibility.

Source:
[Codex Agent Skills documentation](https://developers.openai.com/codex/skills)

The open-source Codex loader corroborates a tiered model with repository, user,
administrator, system, and legacy roots, and follows symlink targets while
guarding against traversal loops.

Source:
[Codex skill loader](https://github.com/openai/codex/blob/main/codex-rs/core-skills/src/loader.rs)

## Root Cause Classification

### Direct defects

1. Child symlink directories are rejected.
2. Codex canonical `.agents/skills` roots are absent.
3. Codex system roots are hidden by a generic dot-directory filter.
4. Bare `$HOME` execution is mislabeled project scope.

### Model defects

1. One skills root per adapter.
2. No origin or placement model.
3. No scope inheritance or precedence.
4. No read/write policy per root.
5. No representation of aliases, equivalent copies, shadowing, or conflicts.
6. Manifest identity is name-only.

### Presentation defects

1. Overview compares names instead of name plus content.
2. `onlyIn` labels global-intersection extras as exclusive.
3. Counts mix undefined concepts of installed, active, inherited, and
   sync-eligible.
4. Repeated action labels hide the source tool in a secondary hint.
5. Scope labels do not show the resolved path or why that scope was selected.

### Planning and execution defects

The investigation found related inconsistencies that become more important
once multiple roots are introduced:

1. Safe-mode target-only skills can produce zero operations and be reported as
   in sync even though the overview shows disagreement.
2. Duplicate names collapse in map-based diff logic.
3. Execution can select the first same-named candidate, making iteration order
   significant.
4. "Converge everything" has no explicit conflict policy for same-name,
   different-content candidates.
5. The confirmation preview is rebuilt without applying the user's item
   selection, although execution does use the selection.
6. Prune/delete behavior does not have enough placement ownership information
   to prove that a target skill is ACS-managed.

## Safety Findings

### Unmanaged prune risk

Once ACS discovers system, plugin, inherited, or legacy roots, prune must not
delete entries merely because they are absent from a selected source.

Deletion should require:

1. A writable destination root.
2. A destination placement explicitly owned by ACS, or explicit user
   confirmation for unmanaged content.
3. Scope compatibility.
4. No system, administrator, or plugin management classification.

### Symlink write risk

The current write guard checks whether the whole skills root is a symlink. It
does not establish a policy for individual child symlinks.

Writing through a child symlink could mutate content outside the apparent
destination root. A future scanner/writer must resolve canonical paths and
make the mutation policy explicit.

### Support-file containment

Support-file traversal needs canonical-path containment checks when symlinks
are allowed. A support-file link should not silently cause ACS to read or copy
arbitrary files outside the skill directory.

### Test isolation

Some integration/E2E tests have paths that can resolve through the real
`HOME`. Before expanding filesystem discovery tests, all suites must use an
isolated temporary home and explicit environment restoration.

This is a prerequisite, not optional cleanup.

## Required Conceptual Separation

The implementation should distinguish three questions.

### 1. Inventory

What skills can the tool discover in the current context?

Inventory includes inherited, system, plugin, legacy, and possibly disabled or
shadowed entries with explicit classifications.

### 2. Effective availability

Which candidate or candidates does the tool expose for a given name after
applying tool-specific precedence and enablement rules?

Do not assume every tool resolves duplicate names identically. Preserve the
candidates even if an effective projection is useful.

### 3. Synchronization set

Which placements are allowed to be used as sources or destinations for this
operation?

This is narrower than inventory. System, administrator, plugin-managed,
disabled, and inherited out-of-scope roots should normally be visible but not
automatically mutable.

## Proposed Domain Model

The exact names can change during design, but the information must be
represented.

```ts
type SkillScope = "repository" | "user" | "administrator" | "system";

type SkillRootKind =
  | "tool-native"
  | "shared"
  | "legacy"
  | "plugin"
  | "system";

type SkillRootAccess = "read-only" | "read-write";

type SkillSyncPolicy =
  | "inventory-only"
  | "source"
  | "destination"
  | "source-and-destination";

interface SkillRoot {
  id: string;
  tool: ToolName;
  path: string;
  scope: SkillScope;
  kind: SkillRootKind;
  access: SkillRootAccess;
  syncPolicy: SkillSyncPolicy;
  priority: number;
  deprecated?: boolean;
}

interface SkillOrigin {
  rootId: string;
  entryPath: string;
  realPath: string;
  isSymlink: boolean;
}

interface SkillCandidate extends Skill {
  ref: string;
  origin: SkillOrigin;
  enabled: boolean;
  syncEligible: boolean;
}

interface SkillInventory {
  roots: SkillRoot[];
  candidates: SkillCandidate[];
  aliases: SkillAlias[];
  equivalents: SkillEquivalentGroup[];
  conflicts: SkillConflict[];
  diagnostics: SkillDiagnostic[];
}
```

### Candidate classification

For candidates with the same logical name:

- **Alias:** Same canonical real path.
- **Equivalent installation:** Different real paths, same content hash.
- **Content conflict:** Same name, different content hash.
- **Shadowed candidate:** Tool precedence makes another candidate effective.
- **Disabled candidate:** Tool configuration excludes it.

Every candidate should remain inspectable. An effective view can be derived,
but should not destroy the underlying placement information.

### Compatibility strategy

To limit initial blast radius:

1. Add a new discovery API returning `SkillInventory`.
2. Keep `readSkills(): Promise<Skill[]>` temporarily as a compatibility
   projection.
3. Move overview and diagnostics to inventory first.
4. Do not enable multi-root writes until destination routing and manifest
   ownership are implemented.
5. Remove the compatibility projection only after all sync paths are
   origin-aware.

## Proposed Discovery Architecture

### Adapter responsibility

Adapters should declare tool semantics, not perform ad hoc directory scans.

Example API:

```ts
interface ToolAdapter {
  getSkillRoots(context: SkillDiscoveryContext): Promise<SkillRoot[]>;
  getSkillWriteRoots(context: SkillWriteContext): Promise<SkillRoot[]>;
  discoverSkills(context: SkillDiscoveryContext): Promise<SkillInventory>;
}
```

### Shared scanner responsibility

A central scanner should:

1. Accept explicit root descriptors.
2. Read physical directories and symlink-to-directory entries.
3. Use `lstat`, `stat`, and `realpath` deliberately.
4. Detect broken links and report diagnostics.
5. Track canonical visited paths to prevent cycles.
6. Validate the expected `SKILL.md`.
7. Parse frontmatter and support files.
8. Enforce support-file containment.
9. Preserve origin and canonical path.
10. Avoid silently collapsing duplicate names.

### Claude Code roots

At minimum:

- User: `~/.claude/skills`
- Repository/project: applicable `.claude/skills` roots
- Plugin: enabled plugin roots, inventory-only by default
- Enterprise/managed: when reliably detectable, read-only

Symlinked children must be supported because the current installation uses
them for all user-level Claude skills.

### Codex roots

At minimum:

- Repository: `.agents/skills` from current directory/ancestors through the
  repository root, following current Codex semantics
- User: `~/.agents/skills`
- Administrator: `/etc/codex/skills`
- System: bundled/system root
- Legacy: `$CODEX_HOME/skills`, normally `~/.codex/skills`

Recommended write policy:

- New user placements: `~/.agents/skills`
- New repository placements: `<selected-repository>/.agents/skills`
- Legacy `.codex/skills`: readable compatibility root, not the default
  destination
- System/administrator roots: never destinations

Legacy migration should be explicit and reversible. It must not silently
duplicate or delete skills.

## Scope Policy

### User scope

`acs --user` should:

- Compare user-managed roots.
- Show system/administrator inventory separately.
- Preserve user-to-user placement.
- Never write into repository roots.

For the current machine, the primary managed count should be:

```text
Claude Code user-managed: 8
Codex user-managed:       24
Codex system/read-only:    5
```

### Repository/project scope

Inside a repository, default synchronization should:

- Compare repository-managed roots.
- Optionally show inherited user/system inventory in a separate section.
- Preserve repository-to-repository placement.
- Never copy inherited global skills into the repository without an explicit
  operation.

For `ccusage`, the repository comparison should report:

```text
Claude Code project: 3
Codex project:       3
Result: in sync
```

### Running from `$HOME`

Bare `acs` from `$HOME` must not call `$HOME` a project merely because it is
the current directory.

Recommended behavior:

1. Resolve whether the current directory belongs to a repository.
2. Check for project `.acs.json`.
3. If neither exists and `cwd === HOME`, default to user scope or clearly
   prompt for user versus directory scope.
4. Display the resolved scope and root path.

An explicit "directory scope" can remain available, but it should not be
confused with repository scope.

## Diff and Reconciliation Design

### Identity

Logical skill identity by name is useful for comparison, but placement
identity must include origin:

```text
<tool>/<scope>/<root-id>/<relative-path>
```

Operations should reference a source candidate and destination root, not only
a skill name.

### Comparison states

At minimum:

- Missing from target.
- Target-only managed placement.
- Same name and same content.
- Same name and different content.
- Equivalent duplicate.
- Alias.
- Shadowed.
- Inventory-only/read-only.
- Disabled.

### One plan for UI and execution

The dashboard, detail view, item selection, confirmation preview, and executor
should consume one immutable reconciliation plan.

This prevents the current inconsistencies where:

- Overview and directional status apply different definitions.
- Safe-mode target-only content can look synchronized.
- Preview does not reflect item selection.
- Execution resolves same-name entries again by iteration order.

### Convergence

"Converge everything" must not choose winners for same-name content conflicts
by tool iteration order.

Conflict policy should be explicit:

- Select a source candidate.
- Keep multiple tool-native variants.
- Skip the conflicted skill.
- Apply an explicit configured precedence rule.

The default should not silently overwrite.

## Manifest and Ownership

A manifest v2 is likely required.

Each managed placement should record:

- Logical skill name.
- Content hash.
- Source candidate reference.
- Destination tool.
- Destination root.
- Destination relative path.
- Scope.
- Write mode: copy or symlink.
- ACS ownership.
- Last synchronized timestamp.

Migration requirements:

1. Continue reading v1 manifests.
2. Do not infer ownership of arbitrary existing files from a v1 name-only key.
3. Upgrade after a successful origin-aware sync.
4. Require placement ownership for automatic prune.
5. Keep rollback/diagnostic information sufficient to explain every delete.

## UI Recommendations

### Overview

Prefer explicit grouping:

```text
Skills
  User-managed
    claude-code 8 · codex 24
    missing from claude-code (16)

  System/read-only
    codex 5

  Legacy
    codex 7 in ~/.codex/skills
    migration available
```

At project scope:

```text
Skills
  Project-managed
    claude-code 3 · codex 3 · in sync

  Inherited user inventory
    claude-code 8 · codex 24
```

### Difference labels

Replace ambiguous `only in` output with:

- Missing from `<tool>`.
- Additional managed placements in `<tool>`.
- Content differs between `<tool-a>` and `<tool-b>`.
- Present in `<tools>` but missing from `<tools>`.

### Actions

Put direction in the primary label:

```text
codex -> claude-code
claude-code -> codex
```

Include the selected scope:

```text
codex -> claude-code (user skills)
```

Do not rely on a secondary hint to distinguish otherwise identical rows.

### Preview

Every operation should show:

- Skill name.
- Source tool and path.
- Destination tool and path.
- Scope.
- Copy/symlink mode.
- Create/update/delete.
- Conflict or warning status.

The preview must be generated from the already filtered selection.

### Diagnostics

Extend `acs doctor` with:

- Roots scanned per tool.
- Roots ignored and why.
- Broken symlinks.
- Symlink loops.
- Skills outside containment.
- Duplicate names.
- Aliases and equivalent copies.
- Content conflicts.
- Legacy roots.
- Read-only roots.
- Disabled skills.
- Scope inference and repository root.

## Phased TDD Execution Plan

### Phase 0: Test isolation and characterization

Goal: Lock down the reported failure without changing behavior.

Tasks:

1. Ensure all filesystem tests set an isolated `HOME`, `CODEX_HOME`, and cwd.
2. Restore environment variables and cwd after every test.
3. Add a real-filesystem fixture with:
   - 8 Claude child symlinks.
   - 17 shared `.agents` directories.
   - 7 legacy Codex directories.
   - 5 Codex system directories.
4. Assert current characterization output is Claude `0`, Codex `7`.
5. Add characterization tests for:
   - Name-only overview.
   - Misleading multi-tool `onlyIn`.
   - Target-only safe-mode status.
   - Preview ignoring item selection.
   - Duplicate-name collapse.

Exit criteria:

- No test reads or writes the real home directory.
- The observed defects are reproducible in isolated fixtures.

### Phase 1: Symlink-aware secure scanner

Goal: Correct directory discovery primitives before tool-specific roots.

Tests first:

1. Physical skill directory.
2. Child symlink to a skill directory.
3. Root directory symlink.
4. Broken child symlink.
5. Circular symlink.
6. Two aliases to one canonical directory.
7. Symlink outside root.
8. Support-file symlink outside skill directory.
9. Malformed frontmatter diagnostic.
10. Stable ordering and deterministic hashes.

Implementation:

- New shared scanner using `lstat`/`stat`/`realpath`.
- Canonical visited-path tracking.
- Explicit containment and warning policy.
- Origin metadata.

Exit criteria:

- Claude's eight user symlinks are discoverable.
- Broken/cyclic/escaping links are diagnostic, not silent or unsafe.

### Phase 2: Root descriptors and tool-specific discovery

Goal: Represent every supported root without enabling broad writes.

Tests first:

1. Claude user root.
2. Claude project root.
3. Claude symlinked children.
4. Claude enabled versus disabled plugin roots, once detection is specified.
5. Codex user `.agents/skills`.
6. Codex repository ancestor `.agents/skills`.
7. Codex legacy `.codex/skills`.
8. Codex system and administrator roots.
9. Codex disabled skill configuration.
10. Repository boundary behavior.

Implementation:

- `SkillRoot`, `SkillOrigin`, `SkillCandidate`, and `SkillInventory`.
- Adapter root declarations.
- Tool-specific precedence and enablement metadata.
- Compatibility `readSkills()` projection.

Exit criteria:

- Inventory from the current home fixture is Claude `8`, Codex `29`.
- User-managed projection is Claude `8`, Codex `24`.
- System roots are marked read-only/inventory-only.

### Phase 3: Alias, duplicate, conflict, and effective views

Goal: Avoid flattening multi-root inventories.

Tests first:

1. Same name and same real path.
2. Same name, different paths, same hash.
3. Same name, different hashes.
4. Higher-priority candidate shadowing.
5. Disabled candidate.
6. Duplicate candidates across user and repository scope.

Implementation:

- Candidate grouping by logical name.
- Alias/equivalent/conflict classifications.
- Tool-specific effective projection.
- Diagnostics for unresolved ambiguity.

Exit criteria:

- No candidate is discarded solely because another has the same name.
- Effective views are derivations, not destructive flattening.

### Phase 4: Scope-aware overview and status

Goal: Make read-only reporting correct before changing synchronization.

Tests first:

1. Current home fixture shows 8/29 inventory.
2. Current home fixture shows 8/24 user-managed comparison.
3. Codex system skills are separate.
4. Legacy skills are identified.
5. `ccusage` fixture reports 3/3 project skills in sync.
6. Same name/different hash reports content drift.
7. Present-in-two-of-three output is accurate.
8. `$HOME` does not silently appear as project scope.
9. Directional status and overview agree.

Implementation:

- Inventory-aware overview.
- Scope grouping.
- Content-aware comparisons.
- Explicit missing/additional/conflict labels.
- Clear scope resolution.
- Unambiguous action labels.

Exit criteria:

- The dashboard accurately explains every count and difference.
- Read-only overview changes do not yet mutate multi-root destinations.

### Phase 5: Origin-qualified planning and preview

Goal: Produce deterministic operations without executing them broadly.

Tests first:

1. Source candidate reference survives planning.
2. Destination root is explicit.
3. User-to-user routing.
4. Repository-to-repository routing.
5. No global-to-repository leakage.
6. No system/plugin destination.
7. Same-name conflict blocks implicit convergence.
8. Item selection filters the final preview.
9. Preview and execution inputs are the same plan.

Implementation:

- Placement-aware operation types.
- Immutable reconciliation plan.
- Destination-root policy.
- Conflict-aware convergence.
- Selection applied directly to the plan.

Exit criteria:

- Every previewed operation has exact source and destination paths.
- Execution can no longer resolve candidates by name alone.

### Phase 6: Manifest v2 and safe writes

Goal: Enable writes and deletes with placement ownership.

Tests first:

1. v1 manifest read compatibility.
2. v2 placement creation.
3. Copy and symlink ownership.
4. Second-run idempotence.
5. Managed placement update.
6. Managed placement prune.
7. Unmanaged target protection.
8. System/plugin/admin protection.
9. Legacy destination migration.
10. Failed-write manifest behavior.

Implementation:

- Manifest v2.
- Ownership-aware executor.
- Atomic writes retained.
- Explicit legacy migration operation.
- Delete guardrails.

Exit criteria:

- Automatic prune only deletes ACS-owned placements.
- Codex new writes use canonical `.agents/skills` roots by default.
- Legacy content is not silently moved or deleted.

### Phase 7: End-to-end validation and migration UX

Goal: Validate actual workflows and document compatibility.

Scenarios:

1. Fresh user-level setup.
2. Existing legacy Codex installation.
3. Claude symlink aliases into `.agents`.
4. Repository-local shared skills.
5. Conflicting same-name user and project skills.
6. Disabled Codex skill.
7. Enabled Claude plugin skill.
8. Broken symlink diagnostics.
9. User-to-user sync.
10. Project-to-project sync.
11. Converge with conflict.
12. Prune with unmanaged content.

Exit criteria:

- Tests, typecheck, lint, and build pass.
- `docs/ADVANCED.md` documents current root and scope semantics.
- Migration behavior is explicit and reversible.

## Recommended Implementation Boundaries

Likely ownership by module:

| Concern | Modules |
|---|---|
| Discovery primitives | new `cli/src/core/skill-discovery.ts`, filesystem utilities |
| Root declaration | adapters, path resolver, repository-root utility |
| Domain types | new `cli/src/types/skills.ts`, plan types |
| Inventory comparison | overview, surface status, diff/reconciliation modules |
| Planning | planner, sync runner, preview |
| Execution | sync executor, adapter write APIs |
| Ownership | manifest types/manager, clean/prune |
| Diagnostics | doctor command and UI renderer |
| Test safety | integration/E2E setup and environment helpers |

Avoid implementing multi-root discovery directly inside each adapter. Root
selection is tool-specific; scanning, canonicalization, diagnostics, and
candidate classification should be shared.

## Acceptance Criteria

### Reported installation

From `/Users/am` in user inventory mode:

- Claude Code inventory reports 8.
- Codex inventory reports 29.
- Codex identifies 5 system/read-only skills.
- Codex identifies 7 legacy user skills.
- User-managed comparison reports Claude 8 versus Codex 24.
- The 16 user-managed skills missing from Claude are listed accurately.

### Project behavior

From `~/ccusage` in project scope:

- Claude Code reports 3 project skills.
- Codex reports 3 project skills.
- The project skills are shown in sync.
- Inherited user skills are not proposed for project copying.

### Symlinks

- Child symlink skills are discovered.
- Root symlinks remain supported.
- Broken and cyclic links produce diagnostics.
- Writes through symlinks follow an explicit, tested policy.
- Support files cannot escape their skill directory silently.

### Diff correctness

- Same-name/different-content skills report content drift.
- Present-in-multiple-tools output is not labeled "only in."
- Overview, directional status, preview, and execution use one plan.
- Item selection changes the final preview.
- Duplicate candidates are not silently collapsed.

### Mutation safety

- System, administrator, and plugin-managed skills are not automatic
  destinations.
- User and repository scopes are never mixed implicitly.
- Prune requires placement ownership.
- Legacy Codex roots are not silently rewritten.
- All writes remain atomic.

### UX

- Scope and resolved path are visible.
- Running from `$HOME` is not mislabeled repository/project scope.
- Directional actions include both source and target in the main label.
- Counts state whether they represent inventory, effective, or managed skills.

## Decisions Required Before Implementation

1. Should the default dashboard emphasize active inventory or the configured
   synchronization scope?
2. Should system skills be included in the headline count or only in a
   separate informational count?
3. How should enabled Claude plugin skills be detected and presented?
4. Which Codex versions must be supported during the `.codex/skills` to
   `.agents/skills` migration?
5. Should ACS ever synchronize plugin-provided skills, or only display them?
6. What is the exact repository-root and nested-root policy for each tool?
7. How should same-name/different-content conflicts be resolved in
   non-interactive mode?
8. Should legacy Codex migration be a dedicated command, a sync option, or a
   doctor repair?
9. Is "directory scope" a supported concept distinct from repository scope?
10. Should a symlink alias be preserved as a symlink when synchronizing, or
    should ACS default to materialized copies unless configured otherwise?

## Recommended First Implementation Slice

The first deliverable should be read-only and narrow:

1. Isolate filesystem tests from the real home directory.
2. Add the exact reported installation fixture.
3. Implement the secure symlink-aware scanner.
4. Add root descriptors for Claude user/project and Codex user/project,
   legacy, and system roots.
5. Build an inventory-only `acs doctor` or overview section.
6. Verify Claude `8`, Codex `29`, managed Codex `24`, and `ccusage` `3/3`.

Do not enable multi-root synchronization in this slice. Correct inventory and
provenance should land first, followed by placement-aware planning and
ownership-safe writes.

This sequence provides immediate diagnostic value while avoiding a premature
write path that could copy system skills, mix scopes, or prune unmanaged
content.

## Code Reference Index

| Finding | Current code |
|---|---|
| Bare interactive mode uses `cwd()` as project base | [`cli/src/ui/run.ts`](../../cli/src/ui/run.ts#L47) |
| One relative skills directory per adapter | [`cli/src/adapters/base.ts`](../../cli/src/adapters/base.ts#L279), [`cli/src/adapters/path-resolver.ts`](../../cli/src/adapters/path-resolver.ts#L71) |
| Shared `readSkills()` reads one root | [`cli/src/adapters/base.ts`](../../cli/src/adapters/base.ts#L325) |
| Child symlinks and dot directories are skipped | [`cli/src/adapters/base.ts`](../../cli/src/adapters/base.ts#L396) |
| Codex is rooted in `.codex` | [`cli/src/adapters/codex.ts`](../../cli/src/adapters/codex.ts#L27) |
| `Skill` has no origin or placement metadata | [`cli/src/types/models.ts`](../../cli/src/types/models.ts#L12) |
| Overview reduces candidates to names | [`cli/src/ui/overview.ts`](../../cli/src/ui/overview.ts#L174) |
| `onlyIn` is based on the all-tool intersection | [`cli/src/ui/overview.ts`](../../cli/src/ui/overview.ts#L125) |
| Difference rendering is capped at 24 names | [`cli/src/ui/overview.ts`](../../cli/src/ui/overview.ts#L371) |
| Source tool is only an action hint | [`cli/src/ui/menu.ts`](../../cli/src/ui/menu.ts#L114) |
| Manifest identity is `type/name` | [`cli/src/types/manifest.ts`](../../cli/src/types/manifest.ts#L31) |
| Directional execution rebuilds from flattened source data | [`cli/src/core/sync-runner.ts`](../../cli/src/core/sync-runner.ts#L135) |
| Existing symlink test does not test child-symlink reads | [`cli/test/adapters/base-symlink.test.ts`](../../cli/test/adapters/base-symlink.test.ts#L128) |
| Codex tests encode `.codex/skills` as the only root | [`cli/test/adapters/codex.test.ts`](../../cli/test/adapters/codex.test.ts#L31) |

## Final Assessment

The current `0` versus `7` result is fully explained:

- Claude's installed skills are symlinked child directories, which ACS rejects.
- Codex's seven visible entries are the only physical, non-hidden directories
  in the one legacy root ACS knows.

The narrow fix is straightforward, but insufficient. ACS needs to move from a
single-directory file-copy model for skills to a multi-root inventory and
placement model. Discovery, effective availability, synchronization
eligibility, and write ownership must become separate concepts.

Until that redesign is complete, adding more roots directly to
`readSkills()` would create ambiguous duplicates and unsafe write/delete
behavior. The recommended path is inventory first, origin-aware planning
second, and owned placement mutation last.
