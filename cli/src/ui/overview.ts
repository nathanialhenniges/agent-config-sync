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

import { homedir } from "node:os";
import chalk from "chalk";
import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import {
  discoverClaudeExtras,
  type ClaudeMcpExtras,
} from "@src/core/mcp-discovery.js";
import type { NormalizedSettings } from "@src/core/settings-mapper.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import {
  SURFACE_LABELS,
  SURFACE_ORDER,
  type SurfaceKey,
} from "./surface-status.js";

/** One tool's standing for a single surface. */
export interface ToolSurfaceCell {
  tool: ToolName;
  supported: boolean;
  count: number;
  items: string[];
}

export interface OverviewSurface {
  key: SurfaceKey;
  label: string;
  /** True when all SUPPORTED tools agree (identical item set / content). */
  inSync: boolean;
  perTool: ToolSurfaceCell[];
  /** Per tool: names it has that at least one other supported tool lacks. */
  onlyIn: Partial<Record<ToolName, string[]>>;
}

export interface Overview {
  tools: ToolName[];
  level: ConfigLevel;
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
  (a: ToolAdapter) => Promise<{ name: string }[]>
> = {
  skills: (a) => a.readSkills(),
  mcp: (a) => a.readMCPServers(),
  commands: (a) => a.readCommands(),
  agents: (a) => a.readAgents(),
};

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
 * Reduce per-tool item sets to "in sync?" + per-tool extras. A tool's extras
 * are the names it holds that are NOT in the intersection shared by every
 * supported tool (i.e. names at least one other supported tool is missing).
 */
function diffCollections(
  cells: { tool: ToolName; supported: boolean; items: string[] }[],
): { inSync: boolean; onlyIn: Partial<Record<ToolName, string[]>> } {
  const supported = cells.filter((c) => c.supported);
  // Intersection of names present in every supported tool.
  let shared: Set<string> | null = null;
  for (const c of supported) {
    const names = new Set<string>(c.items);
    if (shared === null) {
      shared = names;
    } else {
      const next = new Set<string>();
      for (const n of shared) if (names.has(n)) next.add(n);
      shared = next;
    }
  }
  const intersection = shared ?? new Set<string>();

  const onlyIn: Partial<Record<ToolName, string[]>> = {};
  let inSync = true;
  for (const c of supported) {
    const extras = c.items.filter((n) => !intersection.has(n)).sort();
    if (extras.length > 0) {
      onlyIn[c.tool] = extras;
      inSync = false;
    }
  }
  return { inSync, onlyIn };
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
}): Promise<Overview> {
  const { tools, projectDir, level } = params;
  const adapters = tools.map((tool) => ({
    tool,
    adapter: getAdapter({ tool, baseDir: projectDir, level }),
  }));

  const surfaceMap = new Map<SurfaceKey, OverviewSurface>();

  // --- collections (skills / mcp / commands / agents) ---
  for (const key of COLLECTION_KEYS) {
    const read = COLLECTION_READER[key];
    const perTool: ToolSurfaceCell[] = await Promise.all(
      adapters.map(async ({ tool, adapter }) => {
        const supported = Boolean(adapter.getCapabilities()[key]);
        const items = supported
          ? (await read(adapter)).map((i) => i.name).sort()
          : [];
        return { tool, supported, count: items.length, items };
      }),
    );
    const { inSync, onlyIn } = diffCollections(perTool);
    surfaceMap.set(key, {
      key,
      label: SURFACE_LABELS[key],
      inSync,
      perTool,
      onlyIn,
    });
  }

  // --- instructions ---
  surfaceMap.set("instructions", await instructionSurface(adapters));

  // --- settings ---
  surfaceMap.set("settings", await settingsSurface(adapters));

  const overview: Overview = {
    tools,
    level,
    surfaces: SURFACE_ORDER.map((k) => surfaceMap.get(k)!),
  };

  // Claude-only extras: per-project servers + account connectors. At project
  // scope the current project's servers are already on the board, so exclude it.
  if (tools.includes("claude-code")) {
    overview.claudeExtras = await discoverClaudeExtras(
      level === "project" ? { exclude: projectDir } : {},
    );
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

/** Cell value for the table: count, ✓ for in-sync presence, — for unsupported. */
function cellText(cell: ToolSurfaceCell, inSync: boolean): string {
  if (!cell.supported) return chalk.dim("—");
  if (inSync)
    return cell.count === 0 ? chalk.dim("0") : chalk.green(`${cell.count}`);
  return chalk.yellow(`${cell.count}`);
}

/** Strip ANSI SGR color codes (ESC[…m) so padding aligns on visible width. */
const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
function pad(s: string, width: number): string {
  const visible = s.replace(ANSI_RE, "");
  return s + " ".repeat(Math.max(0, width - visible.length));
}

/**
 * Render the overview as a clean chalk table: a column per tool, a row per
 * surface, with the itemized mismatches printed under any surface that is not
 * in sync. This is the headline screen, so mismatches are made obvious.
 */
export function renderOverview(o: Overview): string {
  const out: string[] = [];
  const labelWidth = Math.max(
    "Surface".length,
    ...o.surfaces.map((s) => s.label.length),
  );
  const colWidth = Math.max(6, ...o.tools.map((t) => t.length));

  // Header.
  const header =
    pad(chalk.bold("Surface"), labelWidth) +
    "  " +
    o.tools.map((t) => pad(chalk.bold(t), colWidth)).join("  ") +
    "  " +
    chalk.bold("Sync");
  out.push(header);

  for (const s of o.surfaces) {
    const cells = o.tools.map((tool) => {
      const cell = s.perTool.find((c) => c.tool === tool)!;
      return pad(cellText(cell, s.inSync), colWidth);
    });
    const flag = s.inSync ? chalk.green("✓") : chalk.red("✗");
    out.push(pad(s.label, labelWidth) + "  " + cells.join("  ") + "  " + flag);

    // Itemized mismatches for an out-of-sync surface.
    if (!s.inSync) {
      for (const tool of o.tools) {
        const extras = s.onlyIn[tool];
        if (extras && extras.length > 0) {
          out.push(
            chalk.dim(`    only in ${tool}: `) +
              chalk.yellow(extras.join(", ")),
          );
        }
      }
    }
  }

  renderClaudeExtras(o.claudeExtras, out);
  return out.join("\n");
}

/** Replace the home-dir prefix of a path with `~`. */
function abbrevHome(p: string): string {
  const home = homedir();
  if (p === home) return "~";
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/**
 * Render the Claude-only "other MCP servers" section: project-scoped servers
 * (synced by running inside that project) and the read-only claude.ai account
 * connectors with Codex setup hints.
 */
function renderClaudeExtras(
  extras: ClaudeMcpExtras | undefined,
  out: string[],
): void {
  if (!extras) return;
  const { projectServers, accountConnectors } = extras;
  if (projectServers.length === 0 && accountConnectors.length === 0) return;

  out.push("");
  out.push(
    chalk.bold("Claude — other MCP servers (not in the global sync set):"),
  );

  if (projectServers.length > 0) {
    out.push(
      chalk.dim(
        "  project-scoped — sync by running the tool inside that project:",
      ),
    );
    const width = Math.max(
      ...projectServers.map((p) => abbrevHome(p.project).length),
    );
    for (const p of projectServers) {
      out.push(
        `    ${pad(abbrevHome(p.project), width)}  ${chalk.cyan(p.servers.join(", "))}`,
      );
    }
  }

  if (accountConnectors.length > 0) {
    out.push(
      chalk.dim(
        "  claude.ai account connectors — managed in your Claude account, not synced:",
      ),
    );
    for (const c of accountConnectors) {
      if (c.codexSnippet) {
        out.push(
          `    ${chalk.cyan(c.name)} ${chalk.dim(`→ add to Codex (${c.note}):`)}`,
        );
        for (const line of c.codexSnippet.split("\n")) {
          out.push(chalk.dim(`        ${line}`));
        }
      } else {
        out.push(`    ${chalk.cyan(c.name)} ${chalk.dim(`— ${c.note}`)}`);
      }
    }
    out.push(
      chalk.dim(
        "  (list is approximate — from a local marker, not your live account)",
      ),
    );
  }
}
