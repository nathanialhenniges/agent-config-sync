/**
 * Extra-surface sync (instructions + settings).
 *
 * Skills/MCP/agents/commands flow through the collection diff/manifest engine.
 * Instructions (one file per scope) and settings (a permission posture) don't
 * fit that "named, hashed collection" shape, so they are synced here as a
 * dedicated source -> targets pass that reuses the pure engines
 * (instruction-bridge, settings-mapper) via the adapters' read/write methods.
 *
 * This is invoked by the `sync` command AFTER the collection sync, gated by
 * `sync_config.instructions` / `sync_config.settings`.
 *
 * @since fork
 */

import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import type {
  BridgeResult,
  InstructionStrategy,
} from "@src/core/instruction-bridge.js";
import type {
  MappingReport,
  NormalizedSettings,
} from "@src/core/settings-mapper.js";
import type { ConfigLevel, SyncConfig, ToolName } from "@src/types/config.js";
import type { Manifest } from "@src/types/manifest.js";
import { hashContent, hashInstruction } from "@src/utils/hash.js";

// ── Capability narrowing (the methods live on concrete adapters) ─────────────

interface InstructionCapable {
  readInstructions(): Promise<string | null>;
  writeInstructions(
    content: string,
    strategy?: InstructionStrategy,
  ): Promise<BridgeResult>;
}

interface SettingsCapable {
  readNormalizedSettings(): Promise<{
    settings: NormalizedSettings;
    report: MappingReport;
  }>;
  writeNormalizedSettings(
    ns: NormalizedSettings,
  ): Promise<{ written: string[]; report: MappingReport }>;
}

function asInstructionCapable(
  a: ToolAdapter,
): (ToolAdapter & InstructionCapable) | null {
  const c = a as Partial<InstructionCapable>;
  return typeof c.readInstructions === "function" &&
    typeof c.writeInstructions === "function"
    ? (a as ToolAdapter & InstructionCapable)
    : null;
}

function asSettingsCapable(
  a: ToolAdapter,
): (ToolAdapter & SettingsCapable) | null {
  const c = a as Partial<SettingsCapable>;
  return typeof c.readNormalizedSettings === "function" &&
    typeof c.writeNormalizedSettings === "function"
    ? (a as ToolAdapter & SettingsCapable)
    : null;
}

// ── Public result shape ──────────────────────────────────────────────────────

export interface SurfaceOutcome {
  surface: "instructions" | "settings";
  tool: ToolName;
  /** Files that were (or would be) written. */
  written: string[];
  /** Files left unchanged (idempotent). */
  unchanged: string[];
  /** Lossy-conversion / bridge warnings. */
  warnings: string[];
  /** Set when the surface was skipped, with the reason. */
  skipped?: string;
  /**
   * Set when the target was independently modified since the last sync AND its
   * content also differs from the incoming source, so the write was refused to
   * avoid clobbering it. Holds the human-readable reason. @since fork
   */
  conflict?: string;
}

export interface ExtraSurfacesParams {
  sourceTool: ToolName;
  targetTools: ToolName[];
  projectDir: string;
  level: ConfigLevel;
  syncConfig: SyncConfig;
  instructionStrategy?: InstructionStrategy;
  /** Preview only: compute target paths/warnings but write nothing. */
  dryRun?: boolean;
  /**
   * Last-sync state used as the 3-way merge BASE for conflict detection. When
   * omitted (or with no recorded entry for a surface+tool), that surface is
   * treated as greenfield: the source overwrites with no conflict. @since fork
   */
  manifest?: Manifest;
  /**
   * Override conflict detection: take the source and overwrite even when the
   * target was independently modified since the last sync. @since fork
   */
  force?: boolean;
}

// ── Conflict detection (3-way: BASE = manifest hash) ─────────────────────────

/**
 * Manifest key holding the last-synced instruction hash for a target tool.
 * Lives alongside the collection items (the manifest is a free-form
 * `Record<string, ...>`), so no schema change is needed. @since fork
 */
export function instructionBaseKey(tool: ToolName): string {
  return `instructions/${tool}`;
}

/** Manifest key holding the last-synced settings hash for a target tool. */
export function settingsBaseKey(tool: ToolName): string {
  return `settings/${tool}`;
}

function baseHash(
  manifest: Manifest | undefined,
  key: string,
): string | undefined {
  return manifest?.items[key]?.hash;
}

/**
 * Stable, cross-tool hash of normalized settings. Mirrors the equality used by
 * the status board (posture + web-search + per-MCP-tool gating) so the same two
 * states hash identically regardless of source/target tool. @since fork
 */
export function hashSettings(ns: NormalizedSettings): string {
  const canonical = {
    posture: ns.posture,
    webSearch: ns.webSearch ?? null,
    mcpToolApproval: ns.mcpToolApproval
      ? JSON.stringify(
          ns.mcpToolApproval,
          Object.keys(ns.mcpToolApproval).sort(),
        )
      : null,
  };
  return hashContent(JSON.stringify(canonical));
}

/**
 * Record the just-synced hash as the new BASE so the next sync can detect
 * divergence. Mutates the passed manifest in place (persisting it is the
 * caller's responsibility, mirroring the collection sync's update helpers).
 */
function recordBase(
  manifest: Manifest | undefined,
  key: string,
  hash: string,
  tool: ToolName,
): void {
  if (!manifest) return;
  manifest.items[key] = {
    type: "skill",
    name: key,
    hash,
    last_synced: new Date().toISOString(),
    targets: { [tool]: { synced: true, hash, last_synced: "" } },
  };
}

interface ConflictDecision {
  /** True when the target diverged from BASE and from the incoming source. */
  conflict: boolean;
  /** Human-readable reason (only when `conflict`). */
  reason?: string;
}

/**
 * A CONFLICT exists when the target differs from the recorded BASE (it was
 * edited independently since the last sync) AND the target also differs from
 * the incoming SOURCE (the source isn't already what the target holds).
 *
 * No base (greenfield) → not a conflict. Target == base → not a conflict
 * (clean overwrite). Source == target → not a conflict (nothing to clobber).
 */
function detectConflict(input: {
  sourceHash: string;
  targetHash: string;
  base: string | undefined;
  fileLabel: string;
  tool: ToolName;
}): ConflictDecision {
  const { sourceHash, targetHash, base, fileLabel, tool } = input;
  if (base === undefined) return { conflict: false };
  const targetDivergedFromBase = targetHash !== base;
  const targetDiffersFromSource = targetHash !== sourceHash;
  if (targetDivergedFromBase && targetDiffersFromSource) {
    return {
      conflict: true,
      reason:
        `${fileLabel} for ${tool} was modified since last sync; ` +
        `refusing to overwrite — re-run with --force to take the source`,
    };
  }
  return { conflict: false };
}

// ── Orchestrator ─────────────────────────────────────────────────────────────

export async function syncExtraSurfaces(
  params: ExtraSurfacesParams,
): Promise<SurfaceOutcome[]> {
  const outcomes: SurfaceOutcome[] = [];

  if (params.syncConfig.instructions) {
    outcomes.push(...(await syncInstructions(params)));
  }
  if (params.syncConfig.settings) {
    outcomes.push(...(await syncSettings(params)));
  }

  return outcomes;
}

async function syncInstructions(
  params: ExtraSurfacesParams,
): Promise<SurfaceOutcome[]> {
  const {
    sourceTool,
    targetTools,
    projectDir,
    level,
    dryRun,
    manifest,
    force,
  } = params;
  const strategy = params.instructionStrategy ?? "import";
  const out: SurfaceOutcome[] = [];

  const sourceAdapter = asInstructionCapable(
    getAdapter({ tool: sourceTool, baseDir: projectDir, level }),
  );
  if (!sourceAdapter) return out;

  const content = await sourceAdapter.readInstructions();
  if (content === null || content.trim().length === 0) {
    out.push({
      surface: "instructions",
      tool: sourceTool,
      written: [],
      unchanged: [],
      warnings: [],
      skipped: `no instruction file found for source tool "${sourceTool}"`,
    });
    return out;
  }

  const sourceHash = hashInstruction(content);

  // Materialize the bridge for the SOURCE tool too (deduped). With the @import
  // strategy this rewrites a Claude source's CLAUDE.md to `@AGENTS.md` so the
  // canonical content lives only in AGENTS.md — otherwise the source keeps full
  // content and you get copy-semantics instead of a single source of truth.
  const tools = Array.from(new Set<ToolName>([sourceTool, ...targetTools]));

  for (const tool of tools) {
    const target = asInstructionCapable(
      getAdapter({ tool, baseDir: projectDir, level }),
    );
    if (!target || !target.getCapabilities().instructions) {
      out.push({
        surface: "instructions",
        tool,
        written: [],
        unchanged: [],
        warnings: [],
        skipped: `${tool} does not support instruction files`,
      });
      continue;
    }

    if (dryRun) {
      out.push({
        surface: "instructions",
        tool,
        written: target.getInstructionPaths?.() ?? [],
        unchanged: [],
        warnings: [],
      });
      continue;
    }

    // Conflict gate: never silently clobber a target that diverged from the
    // recorded BASE (unless `force`). The source tool itself is exempt — its
    // file is the source of truth, not a sync target.
    if (tool !== sourceTool && !force) {
      const existing = await target.readInstructions();
      const targetHash = hashInstruction(existing ?? "");
      const fileLabel = target.getInstructionPaths?.()[0] ?? "instructions";
      const decision = detectConflict({
        sourceHash,
        targetHash,
        base: baseHash(manifest, instructionBaseKey(tool)),
        fileLabel,
        tool,
      });
      if (decision.conflict) {
        out.push({
          surface: "instructions",
          tool,
          written: [],
          unchanged: [],
          warnings: [],
          ...(decision.reason ? { conflict: decision.reason } : {}),
        });
        continue;
      }
    }

    const result = await target.writeInstructions(content, strategy);
    if (tool !== sourceTool) {
      recordBase(manifest, instructionBaseKey(tool), sourceHash, tool);
    }
    out.push({
      surface: "instructions",
      tool,
      written: result.written,
      unchanged: result.unchanged,
      warnings: result.warnings,
    });
  }

  return out;
}

async function syncSettings(
  params: ExtraSurfacesParams,
): Promise<SurfaceOutcome[]> {
  const {
    sourceTool,
    targetTools,
    projectDir,
    level,
    dryRun,
    manifest,
    force,
  } = params;
  const out: SurfaceOutcome[] = [];

  const sourceAdapter = asSettingsCapable(
    getAdapter({ tool: sourceTool, baseDir: projectDir, level }),
  );
  if (!sourceAdapter) return out;

  const { settings, report: readReport } =
    await sourceAdapter.readNormalizedSettings();
  const sourceHash = hashSettings(settings);

  for (const tool of targetTools) {
    const target = asSettingsCapable(
      getAdapter({ tool, baseDir: projectDir, level }),
    );
    if (!target || !target.getCapabilities().settings) {
      out.push({
        surface: "settings",
        tool,
        written: [],
        unchanged: [],
        warnings: [],
        skipped: `${tool} does not support settings sync`,
      });
      continue;
    }

    if (dryRun) {
      out.push({
        surface: "settings",
        tool,
        written: [],
        unchanged: [],
        warnings: readReport.warnings,
      });
      continue;
    }

    // Conflict gate: refuse to clobber settings that diverged from the recorded
    // BASE since the last sync (unless `force`). The source tool is exempt.
    if (tool !== sourceTool && !force) {
      const current = (await target.readNormalizedSettings()).settings;
      const targetHash = hashSettings(current);
      const decision = detectConflict({
        sourceHash,
        targetHash,
        base: baseHash(manifest, settingsBaseKey(tool)),
        fileLabel: "settings",
        tool,
      });
      if (decision.conflict) {
        out.push({
          surface: "settings",
          tool,
          written: [],
          unchanged: [],
          warnings: [],
          ...(decision.reason ? { conflict: decision.reason } : {}),
        });
        continue;
      }
    }

    const { written, report } = await target.writeNormalizedSettings(settings);
    if (tool !== sourceTool) {
      recordBase(manifest, settingsBaseKey(tool), sourceHash, tool);
    }
    out.push({
      surface: "settings",
      tool,
      written,
      unchanged: [],
      warnings: [...readReport.warnings, ...report.warnings],
    });
  }

  return out;
}
