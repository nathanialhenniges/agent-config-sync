/**
 * Surface status — the data behind the interactive status board.
 *
 * Reduces the engine's internal item types to the five user-facing "nouns"
 * (Skills, MCP servers, Instructions, Settings, Commands — plus Subagents) and,
 * for a given source→target direction, reports per-noun whether things are
 * in sync, differ (and by how much), are empty, or unsupported by a tool.
 *
 * Pure-ish: it reads via the adapters/registry and reuses calculateDiff and the
 * fork's readInstructions/readNormalizedSettings — no writes. Unit-testable with
 * mock-fs.
 *
 * @since fork
 */

import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import { calculateDiff } from "@src/core/diff.js";
import type { NormalizedSettings } from "@src/core/settings-mapper.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import type { ItemType, Manifest } from "@src/types/manifest.js";

export type SurfaceKey =
  | "skills"
  | "mcp"
  | "instructions"
  | "settings"
  | "commands"
  | "agents";

export type SurfaceState = "in-sync" | "differs" | "unsupported" | "empty";

export interface SurfaceStatus {
  key: SurfaceKey;
  label: string;
  state: SurfaceState;
  /** Number of items/files that would change (0 for in-sync/empty/unsupported). */
  diffCount: number;
}

export interface StatusBoard {
  sourceTool: ToolName;
  targetTool: ToolName;
  level: ConfigLevel;
  surfaces: SurfaceStatus[];
}

/** Human labels, in display order. */
export const SURFACE_LABELS: Record<SurfaceKey, string> = {
  skills: "Skills",
  mcp: "MCP servers",
  instructions: "Instructions",
  settings: "Settings & permissions",
  commands: "Commands",
  agents: "Subagents",
};

export const SURFACE_ORDER: SurfaceKey[] = [
  "skills",
  "mcp",
  "instructions",
  "settings",
  "commands",
  "agents",
];

/** itemType (engine) -> surface key (UI). */
const ITEM_TYPE_TO_SURFACE: Record<ItemType, SurfaceKey> = {
  skill: "skills",
  mcp: "mcp",
  agent: "agents",
  command: "commands",
};

const EMPTY_MANIFEST: Manifest = {
  version: "1.0.0",
  last_synced: "",
  items: {},
};

// ── Runtime capability narrowing (methods live on concrete adapters) ─────────

interface InstructionReader {
  readInstructions(): Promise<string | null>;
}
interface SettingsReader {
  readNormalizedSettings(): Promise<{ settings: NormalizedSettings }>;
}
function asInstructionReader(a: ToolAdapter): InstructionReader | null {
  const c = a as Partial<InstructionReader>;
  return typeof c.readInstructions === "function"
    ? (a as unknown as InstructionReader)
    : null;
}
function asSettingsReader(a: ToolAdapter): SettingsReader | null {
  const c = a as Partial<SettingsReader>;
  return typeof c.readNormalizedSettings === "function"
    ? (a as unknown as SettingsReader)
    : null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function collectionState(
  supported: boolean,
  diffCount: number,
  sourceCount: number,
  targetCount: number,
): SurfaceState {
  if (!supported) return "unsupported";
  if (diffCount > 0) return "differs";
  if (sourceCount === 0 && targetCount === 0) return "empty";
  return "in-sync";
}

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

// ── Public API ─────────────────────────────────────────────────────────────

export async function computeSurfaceStatus(params: {
  sourceTool: ToolName;
  targetTool: ToolName;
  projectDir: string;
  level: ConfigLevel;
}): Promise<StatusBoard> {
  const { sourceTool, targetTool, projectDir, level } = params;
  const source = getAdapter({ tool: sourceTool, baseDir: projectDir, level });
  const target = getAdapter({ tool: targetTool, baseDir: projectDir, level });
  const cap = target.getCapabilities();
  const srcCap = source.getCapabilities();

  // --- collections (skills / mcp / agents / commands) via one diff ---
  const [srcSkills, srcMcp, srcAgents, srcCommands] = await Promise.all([
    source.readSkills(),
    source.readMCPServers(),
    source.readAgents(),
    source.readCommands(),
  ]);
  const [tgtSkills, tgtMcp, tgtAgents, tgtCommands] = await Promise.all([
    cap.skills ? target.readSkills() : Promise.resolve([]),
    cap.mcp ? target.readMCPServers() : Promise.resolve([]),
    cap.agents ? target.readAgents() : Promise.resolve([]),
    cap.commands ? target.readCommands() : Promise.resolve([]),
  ]);

  const diff = calculateDiff({
    sourceSkills: srcSkills,
    targetSkills: tgtSkills,
    sourceMCPServers: srcMcp,
    targetMCPServers: tgtMcp,
    sourceAgents: srcAgents,
    targetAgents: tgtAgents,
    sourceCommands: srcCommands,
    targetCommands: tgtCommands,
    manifest: EMPTY_MANIFEST,
    mode: "safe",
    targetTool,
    targetCapabilities: {
      skills: cap.skills,
      mcp: cap.mcp,
      agents: cap.agents,
      commands: cap.commands,
    },
  });

  const counts: Partial<Record<SurfaceKey, number>> = {};
  for (const op of [...diff.toCreate, ...diff.toUpdate]) {
    const key = ITEM_TYPE_TO_SURFACE[op.itemType];
    counts[key] = (counts[key] ?? 0) + 1;
  }

  const srcCounts: Record<SurfaceKey, number> = {
    skills: srcSkills.length,
    mcp: srcMcp.length,
    agents: srcAgents.length,
    commands: srcCommands.length,
    instructions: 0,
    settings: 0,
  };
  const tgtCounts: Record<SurfaceKey, number> = {
    skills: tgtSkills.length,
    mcp: tgtMcp.length,
    agents: tgtAgents.length,
    commands: tgtCommands.length,
    instructions: 0,
    settings: 0,
  };

  const surfaceMap = new Map<SurfaceKey, SurfaceStatus>();
  const collectionKeys: SurfaceKey[] = ["skills", "mcp", "agents", "commands"];
  for (const key of collectionKeys) {
    const supported = Boolean(cap[key as keyof typeof cap]);
    const diffCount = counts[key] ?? 0;
    surfaceMap.set(key, {
      key,
      label: SURFACE_LABELS[key],
      state: collectionState(
        supported,
        diffCount,
        srcCounts[key],
        tgtCounts[key],
      ),
      diffCount,
    });
  }

  // --- instructions ---
  surfaceMap.set(
    "instructions",
    await instructionStatus(
      source,
      target,
      cap.instructions,
      srcCap.instructions,
    ),
  );

  // --- settings ---
  surfaceMap.set(
    "settings",
    await settingsStatus(source, target, cap.settings, srcCap.settings),
  );

  return {
    sourceTool,
    targetTool,
    level,
    surfaces: SURFACE_ORDER.map((k) => surfaceMap.get(k)!),
  };
}

async function instructionStatus(
  source: ToolAdapter,
  target: ToolAdapter,
  targetSupports?: boolean,
  sourceSupports?: boolean,
): Promise<SurfaceStatus> {
  const base = {
    key: "instructions" as const,
    label: SURFACE_LABELS.instructions,
  };
  const si = asInstructionReader(source);
  const ti = asInstructionReader(target);
  if (!targetSupports || !sourceSupports || !si || !ti) {
    return { ...base, state: "unsupported", diffCount: 0 };
  }
  const norm = (s: string | null) => (s ?? "").trim();
  const src = norm(await si.readInstructions());
  const tgt = norm(await ti.readInstructions());
  if (src === "" && tgt === "")
    return { ...base, state: "empty", diffCount: 0 };
  if (src === tgt) return { ...base, state: "in-sync", diffCount: 0 };
  return { ...base, state: "differs", diffCount: 1 };
}

async function settingsStatus(
  source: ToolAdapter,
  target: ToolAdapter,
  targetSupports?: boolean,
  sourceSupports?: boolean,
): Promise<SurfaceStatus> {
  const base = { key: "settings" as const, label: SURFACE_LABELS.settings };
  const ss = asSettingsReader(source);
  const ts = asSettingsReader(target);
  if (!targetSupports || !sourceSupports || !ss || !ts) {
    return { ...base, state: "unsupported", diffCount: 0 };
  }
  const a = (await ss.readNormalizedSettings()).settings;
  const b = (await ts.readNormalizedSettings()).settings;
  return settingsEqual(a, b)
    ? { ...base, state: "in-sync", diffCount: 0 }
    : { ...base, state: "differs", diffCount: 1 };
}
