/**
 * Multi-tool overview — the opening headline screen.
 *
 * Where surface-status.ts answers "what would change going source→target", the
 * overview answers "what does EVERY tool currently have, and where do they
 * disagree". Per surface (SURFACE_ORDER) it reads each tool's config and reports
 * each tool's item counts/names plus, when the supported tools don't all agree,
 * the exact mismatches (onlyIn[tool] = names that tool has which some other
 * supported tool lacks).
 *
 * Pure read via adapters/registry (no writes); reuses the runtime
 * typeof-narrowing pattern from surface-status.ts for the fork-only
 * readInstructions / readNormalizedSettings methods. Unit-testable with mock-fs.
 *
 * @since fork
 */

import chalk from "chalk";
import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import {
  discoverClaudeExtras,
  type ClaudeMcpExtras,
} from "@src/core/mcp-discovery.js";
import type { NormalizedSettings } from "@src/core/settings-mapper.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import type { SkillInventory } from "@src/types/skills.js";
import {
  SURFACE_LABELS,
  SURFACE_ORDER,
  type SurfaceKey,
} from "./surface-status.js";
import { abbrevHome, card, glyph, pad, type BadgeKind } from "./theme.js";

/** One tool's standing for a single surface. */
export interface ToolSurfaceCell {
  tool: ToolName;
  supported: boolean;
  count: number;
  items: string[];
  itemHashes?: Record<string, string>;
  managedCount?: number;
  readOnlyCount?: number;
  legacyCount?: number;
  inheritedCount?: number;
  conflicts?: string[];
}

export interface OverviewSurface {
  key: SurfaceKey;
  label: string;
  /** True when all SUPPORTED tools agree (identical item set / content). */
  inSync: boolean;
  perTool: ToolSurfaceCell[];
  /** Per tool: names exclusively present in that tool. */
  onlyIn: Partial<Record<ToolName, string[]>>;
  /** Per tool: managed names absent from that tool. */
  missingFrom?: Partial<Record<ToolName, string[]>>;
  /** Managed names present with different content hashes. */
  contentDiffers?: string[];
}

export interface Overview {
  tools: ToolName[];
  level: ConfigLevel;
  scopeLabel?: "user" | "project" | "directory";
  scopePath?: string;
  surfaces: OverviewSurface[];
  /**
   * Claude-only extras shown for awareness, not part of the syncable comparison:
   * per-project servers and account-level claude.ai connectors. Present only
   * when claude-code is among the tools. @since fork
   */
  claudeExtras?: ClaudeMcpExtras;
}

/** Surfaces backed by an adapter list read (name + hash items). */
const COLLECTION_KEYS = ["skills", "mcp", "commands", "agents"] as const;
type CollectionKey = (typeof COLLECTION_KEYS)[number];

/** Which adapter read backs each collection surface. */
const COLLECTION_READER: Record<
  CollectionKey,
  (a: ToolAdapter) => Promise<{ name: string; hash: string }[]>
> = {
  skills: (a) => a.readSkills(),
  mcp: (a) => a.readMCPServers(),
  commands: (a) => a.readCommands(),
  agents: (a) => a.readAgents(),
};

interface SkillDiscoveryReader {
  discoverSkills(): Promise<SkillInventory>;
}

function asSkillDiscoveryReader(
  adapter: ToolAdapter,
): SkillDiscoveryReader | null {
  return typeof (adapter as Partial<SkillDiscoveryReader>).discoverSkills ===
    "function"
    ? (adapter as SkillDiscoveryReader)
    : null;
}

// ── Runtime capability narrowing (fork-only methods on concrete adapters) ────

interface InstructionReader {
  readInstructions(): Promise<string | null>;
}
interface SettingsReader {
  readNormalizedSettings(): Promise<{ settings: NormalizedSettings }>;
}
function asInstructionReader(a: ToolAdapter): InstructionReader | null {
  return typeof (a as Partial<InstructionReader>).readInstructions ===
    "function"
    ? (a as unknown as InstructionReader)
    : null;
}
function asSettingsReader(a: ToolAdapter): SettingsReader | null {
  return typeof (a as Partial<SettingsReader>).readNormalizedSettings ===
    "function"
    ? (a as unknown as SettingsReader)
    : null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function sortedJSON(obj: Record<string, unknown> | undefined): string {
  if (!obj) return "{}";
  return JSON.stringify(obj, Object.keys(obj).sort());
}

/** Cross-tool settings equality: posture + web + per-MCP-tool gating. */
function settingsEqual(
  a: NormalizedSettings | null,
  b: NormalizedSettings | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.posture === b.posture &&
    (a.webSearch ?? null) === (b.webSearch ?? null) &&
    sortedJSON(a.mcpToolApproval) === sortedJSON(b.mcpToolApproval)
  );
}

/**
 * Compare per-tool item sets and report exactly where the supported tools
 * disagree:
 *  - `missingFrom[tool]` — names another supported tool has that this one lacks
 *  - `onlyIn[tool]`      — names present in exactly that one tool
 *  - `contentDiffers`    — names present in 2+ tools with differing content
 * `inSync` is true only when every supported tool holds the same names with the
 * same content.
 */
function diffCollections(
  cells: {
    tool: ToolName;
    supported: boolean;
    items: string[];
    itemHashes?: Record<string, string>;
  }[],
): {
  inSync: boolean;
  onlyIn: Partial<Record<ToolName, string[]>>;
  missingFrom: Partial<Record<ToolName, string[]>>;
  contentDiffers: string[];
} {
  const supported = cells.filter((c) => c.supported);
  const union = new Set<string>();
  for (const c of supported) {
    for (const name of c.items) union.add(name);
  }

  const onlyIn: Partial<Record<ToolName, string[]>> = {};
  const missingFrom: Partial<Record<ToolName, string[]>> = {};
  const contentDiffers: string[] = [];
  let inSync = true;

  for (const c of supported) {
    const present = new Set(c.items);
    const missing = [...union].filter((name) => !present.has(name)).sort();
    missingFrom[c.tool] = missing;
    if (missing.length > 0) inSync = false;
  }

  for (const name of [...union].sort()) {
    const presentIn = supported.filter((cell) => cell.items.includes(name));
    if (presentIn.length === 1) {
      const tool = presentIn[0]!.tool;
      onlyIn[tool] = [...(onlyIn[tool] ?? []), name];
    }

    const hashes = new Set(
      presentIn
        .map((cell) => cell.itemHashes?.[name])
        .filter((hash): hash is string => typeof hash === "string"),
    );
    if (hashes.size > 1) {
      contentDiffers.push(name);
      inSync = false;
    }
  }

  return { inSync, onlyIn, missingFrom, contentDiffers };
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Read every tool's config and compute, per surface, what each tool holds and
 * exactly where the supported tools disagree.
 */
export async function computeOverview(params: {
  tools: ToolName[];
  projectDir: string;
  level: ConfigLevel;
  scopeLabel?: "user" | "project" | "directory";
  homeDir?: string;
}): Promise<Overview> {
  const { tools, projectDir, level, scopeLabel, homeDir } = params;
  const adapters = tools.map((tool) => ({
    tool,
    adapter: getAdapter({
      tool,
      baseDir: projectDir,
      level,
      ...(homeDir ? { homeDir } : {}),
    }),
  }));

  const surfaceMap = new Map<SurfaceKey, OverviewSurface>();

  // --- collections (skills / mcp / commands / agents) ---
  for (const key of COLLECTION_KEYS) {
    const read = COLLECTION_READER[key];
    const perTool: ToolSurfaceCell[] = await Promise.all(
      adapters.map(async ({ tool, adapter }) => {
        const supported = Boolean(adapter.getCapabilities()[key]);
        if (!supported) return { tool, supported, count: 0, items: [] };

        if (key === "skills") {
          const discovery = asSkillDiscoveryReader(adapter);
          if (discovery) {
            const inventory = await discovery.discoverSkills();
            const managed = inventory.managedCandidates;
            const items = managed.map((candidate) => candidate.name).sort();
            return {
              tool,
              supported,
              count:
                level === "project"
                  ? managed.length
                  : inventory.effectiveCandidates.length,
              items,
              itemHashes: Object.fromEntries(
                managed.map((candidate) => [candidate.name, candidate.hash]),
              ),
              managedCount: managed.length,
              readOnlyCount:
                level === "project"
                  ? inventory.effectiveCandidates.filter(
                      (candidate) =>
                        candidate.root.scope === "project" &&
                        !candidate.syncEligible,
                    ).length
                  : inventory.effectiveCandidates.filter(
                      (candidate) => !candidate.syncEligible,
                    ).length,
              legacyCount: inventory.candidates.filter(
                (candidate) =>
                  candidate.root.kind === "legacy" &&
                  (level === "user" || candidate.root.scope === "project"),
              ).length,
              inheritedCount:
                level === "project"
                  ? inventory.effectiveCandidates.filter(
                      (candidate) => candidate.root.scope !== "project",
                    ).length
                  : 0,
              conflicts: inventory.conflicts.map((conflict) => conflict.name),
            };
          }
        }

        const collection = await read(adapter);
        const items = collection.map((item) => item.name).sort();
        return {
          tool,
          supported,
          count: items.length,
          items,
          itemHashes: Object.fromEntries(
            collection.map((item) => [item.name, item.hash]),
          ),
        };
      }),
    );
    const { inSync, onlyIn, missingFrom, contentDiffers } =
      diffCollections(perTool);
    surfaceMap.set(key, {
      key,
      label: SURFACE_LABELS[key],
      inSync,
      perTool,
      onlyIn,
      missingFrom,
      contentDiffers,
    });
  }

  // --- instructions ---
  surfaceMap.set("instructions", await instructionSurface(adapters));

  // --- settings ---
  surfaceMap.set("settings", await settingsSurface(adapters));

  const overview: Overview = {
    tools,
    level,
    scopeLabel: scopeLabel ?? level,
    scopePath: projectDir,
    surfaces: SURFACE_ORDER.map((k) => surfaceMap.get(k)!),
  };

  // Claude-only extras: per-project servers + account connectors. At project
  // scope the current project's servers are already on the board, so exclude it.
  if (tools.includes("claude-code")) {
    overview.claudeExtras = await discoverClaudeExtras({
      ...(level === "project" ? { exclude: projectDir } : {}),
      ...(homeDir ? { homeDir } : {}),
    });
  }

  return overview;
}

async function instructionSurface(
  adapters: { tool: ToolName; adapter: ToolAdapter }[],
): Promise<OverviewSurface> {
  const base = {
    key: "instructions" as const,
    label: SURFACE_LABELS.instructions,
  };
  const norm = (s: string | null) => (s ?? "").trim();

  const perTool: { cell: ToolSurfaceCell; content: string | null }[] =
    await Promise.all(
      adapters.map(async ({ tool, adapter }) => {
        const supported = Boolean(adapter.getCapabilities().instructions);
        const reader = supported ? asInstructionReader(adapter) : null;
        const content = reader ? norm(await reader.readInstructions()) : null;
        // count = 1 when the tool has non-empty instruction content.
        const count = content ? 1 : 0;
        return {
          cell: { tool, supported, count, items: [] },
          content,
        };
      }),
    );

  const supported = perTool.filter((p) => p.cell.supported);
  // Reference content = the first non-empty supported tool (else "").
  const reference = supported.find((p) => p.content)?.content ?? "";
  const onlyIn: Partial<Record<ToolName, string[]>> = {};
  let inSync = true;
  for (const p of supported) {
    if ((p.content ?? "") !== reference) {
      inSync = false;
      // Mark the divergence with the first line of this tool's content.
      const firstLine = (p.content ?? "").split("\n")[0] ?? "";
      onlyIn[p.cell.tool] = firstLine ? [firstLine] : ["(empty)"];
    }
  }

  return {
    ...base,
    inSync,
    perTool: perTool.map((p) => p.cell),
    onlyIn,
  };
}

async function settingsSurface(
  adapters: { tool: ToolName; adapter: ToolAdapter }[],
): Promise<OverviewSurface> {
  const base = { key: "settings" as const, label: SURFACE_LABELS.settings };

  const perTool: {
    cell: ToolSurfaceCell;
    settings: NormalizedSettings | null;
  }[] = await Promise.all(
    adapters.map(async ({ tool, adapter }) => {
      const supported = Boolean(adapter.getCapabilities().settings);
      const reader = supported ? asSettingsReader(adapter) : null;
      const settings = reader
        ? (await reader.readNormalizedSettings()).settings
        : null;
      return {
        cell: { tool, supported, count: settings ? 1 : 0, items: [] },
        settings,
      };
    }),
  );

  const supported = perTool.filter((p) => p.cell.supported);
  const reference = supported[0]?.settings ?? null;
  const onlyIn: Partial<Record<ToolName, string[]>> = {};
  let inSync = true;
  for (const p of supported) {
    if (!settingsEqual(p.settings, reference)) {
      inSync = false;
      const posture = p.settings?.posture ?? "(none)";
      onlyIn[p.cell.tool] = [posture];
    }
  }

  return {
    ...base,
    inSync,
    perTool: perTool.map((p) => p.cell),
    onlyIn,
  };
}

// ── Terminal rendering ───────────────────────────────────────────────────────

/** Overall status of a surface (drives the leading marker + word). */
function surfaceKind(s: OverviewSurface): BadgeKind {
  const supported = s.perTool.filter((c) => c.supported);
  if (supported.length === 0) return "na";
  if (!s.inSync) return "differs";
  return supported.every((c) => c.count === 0) ? "empty" : "synced";
}

/** Max content width: the terminal, capped so nothing sprawls edge-to-edge. */
function contentWidth(): number {
  return Math.min(process.stdout.columns ?? 80, 100);
}

const KIND_MARKER: Record<BadgeKind, string> = {
  differs: chalk.yellow(glyph.diff),
  synced: chalk.green(glyph.ok),
  empty: chalk.dim(glyph.empty),
  na: chalk.dim(glyph.na),
};
const KIND_WORD: Record<BadgeKind, string> = {
  differs: "differs",
  synced: "synced",
  empty: "empty",
  na: "n/a",
};

/** Per-tool counts as `tool N · tool N`, colored by role; "—" if unsupported. */
function countsLine(s: OverviewSurface, tools: ToolName[]): string {
  return tools
    .map((t) => {
      const c = s.perTool.find((x) => x.tool === t)!;
      let v = !c.supported
        ? chalk.dim(glyph.na)
        : c.count === 0
          ? chalk.dim("0")
          : s.inSync
            ? chalk.green(`${c.count}`)
            : s.onlyIn[t]?.length
              ? chalk.yellow(`${c.count}`)
              : chalk.white(`${c.count}`);
      if (c.supported && c.managedCount !== undefined) {
        const details: string[] = [];
        if (c.managedCount !== c.count) {
          details.push(`${c.managedCount} managed`);
        }
        if ((c.readOnlyCount ?? 0) > 0) {
          details.push(`${c.readOnlyCount} read-only`);
        }
        if ((c.legacyCount ?? 0) > 0) {
          details.push(`${c.legacyCount} legacy`);
        }
        if ((c.inheritedCount ?? 0) > 0) {
          details.push(`${c.inheritedCount} inherited`);
        }
        if (details.length > 0) {
          v += chalk.dim(` (${details.join(", ")})`);
        }
      }
      return `${chalk.dim(t)} ${v}`;
    })
    .join(chalk.dim("  ·  "));
}

/** Lay names out as a left-aligned, word-safe grid within `width`. */
function itemGrid(items: string[], indent: number, width: number): string[] {
  const avail = Math.max(20, width - indent);
  const longest = Math.max(...items.map((i) => i.length));
  const cell = Math.min(longest, avail) + 2;
  const cols = Math.max(1, Math.floor(avail / cell));
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += cols) {
    const slice = items.slice(i, i + cols);
    const line = slice
      .map((it, idx) => (idx === slice.length - 1 ? it : it.padEnd(cell)))
      .join("");
    rows.push(" ".repeat(indent) + chalk.yellow(line));
  }
  return rows;
}

/**
 * Render the dashboard as per-surface cards: a header card with a one-line
 * verdict, then one block per surface (marker + label + per-tool counts), with
 * differing surfaces expanding their "only in X" items as a word-safe grid.
 * In-sync / empty surfaces stay on a single line. A legend + the demoted Claude
 * extras card close it out.
 */
export function renderOverview(o: Overview): string {
  const out: string[] = [];
  const width = contentWidth();

  // --- header card ---
  const inSync = o.surfaces.filter((s) => s.inSync).length;
  const differ = o.surfaces.length - inSync;
  const verdict =
    differ === 0
      ? chalk.green(`all ${o.surfaces.length} surfaces in sync`)
      : `${chalk.green(`${inSync} in sync`)} ${chalk.dim("·")} ${chalk.yellow(`${differ} need attention`)}`;
  const headerBody =
    `${chalk.dim("Comparing")}  ${o.tools.map((t) => chalk.cyan(t)).join(chalk.dim("  ·  "))}   ${chalk.dim(`(${o.scopeLabel ?? o.level} scope: ${abbrevHome(o.scopePath ?? "")})`)}\n` +
    verdict;
  out.push(card(headerBody, { title: "acs" }));
  out.push("");

  // --- per-surface cards ---
  const isCollection = (k: SurfaceKey): k is CollectionKey =>
    (COLLECTION_KEYS as readonly SurfaceKey[]).includes(k);

  for (const s of o.surfaces) {
    const kind = surfaceKind(s);
    let head = `  ${KIND_MARKER[kind]} ${chalk.bold(s.label)}`;
    if (isCollection(s.key)) head += `   ${countsLine(s, o.tools)}`;
    if (kind !== "differs") head += `   ${chalk.dim(KIND_WORD[kind])}`;
    out.push(head);

    if (!s.inSync) {
      if (isCollection(s.key)) {
        for (const tool of o.tools) {
          const missing = s.missingFrom?.[tool];
          if (!missing?.length) continue;
          const label =
            `missing from ${tool}` +
            (missing.length > 1 ? ` (${missing.length})` : "");
          const inline = missing.join(", ");
          if (5 + label.length + 2 + inline.length <= width) {
            out.push(`     ${chalk.dim(`${label}: `)}${chalk.yellow(inline)}`);
          } else {
            out.push(`     ${chalk.dim(label)}`);
            for (const row of itemGrid(missing, 7, width)) out.push(row);
          }
        }
        if (s.contentDiffers?.length) {
          const label =
            "content differs" +
            (s.contentDiffers.length > 1
              ? ` (${s.contentDiffers.length})`
              : "");
          const inline = s.contentDiffers.join(", ");
          if (5 + label.length + 2 + inline.length <= width) {
            out.push(`     ${chalk.dim(`${label}: `)}${chalk.yellow(inline)}`);
          } else {
            out.push(`     ${chalk.dim(label)}`);
            for (const row of itemGrid(s.contentDiffers, 7, width)) {
              out.push(row);
            }
          }
        }
      } else {
        for (const tool of o.tools) {
          const extras = s.onlyIn[tool];
          if (!extras?.length) continue;
          const label =
            `differs in ${tool}` +
            (extras.length > 1 ? ` (${extras.length})` : "");
          const inline = extras.join(", ");
          if (5 + label.length + 2 + inline.length <= width) {
            out.push(`     ${chalk.dim(`${label}: `)}${chalk.yellow(inline)}`);
          } else {
            out.push(`     ${chalk.dim(label)}`);
            for (const row of itemGrid(extras, 7, width)) out.push(row);
          }
        }
      }
      out.push(""); // breathing room after an expanded block
    }
  }

  // --- legend ---
  if (out[out.length - 1] !== "") out.push("");
  out.push(
    chalk.dim(
      `  ${glyph.ok} synced   ${glyph.diff} differs   ${glyph.empty} empty   ${glyph.na} n/a`,
    ),
  );

  const extras = renderClaudeExtras(o.claudeExtras);
  if (extras) {
    out.push("");
    out.push(extras);
  }
  return out.join("\n");
}

/**
 * The Claude-only "other MCP servers" section as a demoted secondary card:
 * project-scoped servers (synced by running inside that project) + read-only
 * claude.ai account connectors with Codex setup snippets. Returns null if none.
 */
function renderClaudeExtras(
  extras: ClaudeMcpExtras | undefined,
): string | null {
  if (!extras) return null;
  const { projectServers, accountConnectors } = extras;
  if (projectServers.length === 0 && accountConnectors.length === 0)
    return null;

  const lines: string[] = [];

  if (projectServers.length > 0) {
    lines.push(
      chalk.dim("project-scoped — run the tool inside that project to sync:"),
    );
    const width = Math.max(
      ...projectServers.map((p) => abbrevHome(p.project).length),
    );
    for (const p of projectServers) {
      lines.push(
        `  ${pad(abbrevHome(p.project), width)}  ${chalk.cyan(p.servers.join(", "))}`,
      );
    }
  }

  if (accountConnectors.length > 0) {
    if (lines.length) lines.push("");
    lines.push(
      chalk.dim("claude.ai connectors — managed in your account, not synced:"),
    );
    for (const c of accountConnectors) {
      if (c.codexSnippet) {
        lines.push(
          `  ${chalk.cyan(c.name)} ${chalk.dim(`→ add to Codex (${c.note}):`)}`,
        );
        for (const line of c.codexSnippet.split("\n")) {
          lines.push(chalk.dim(`      ${line}`));
        }
      } else {
        lines.push(`  ${chalk.cyan(c.name)} ${chalk.dim(`— ${c.note}`)}`);
      }
    }
    lines.push(
      chalk.dim("approximate — from a local marker, not your live account"),
    );
  }

  return card(lines.join("\n"), {
    title: chalk.dim("Claude · other MCP servers"),
    dim: true,
  });
}
