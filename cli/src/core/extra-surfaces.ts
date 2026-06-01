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
  const { sourceTool, targetTools, projectDir, level, dryRun } = params;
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

    const result = await target.writeInstructions(content, strategy);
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
  const { sourceTool, targetTools, projectDir, level, dryRun } = params;
  const out: SurfaceOutcome[] = [];

  const sourceAdapter = asSettingsCapable(
    getAdapter({ tool: sourceTool, baseDir: projectDir, level }),
  );
  if (!sourceAdapter) return out;

  const { settings, report: readReport } =
    await sourceAdapter.readNormalizedSettings();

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

    const { written, report } = await target.writeNormalizedSettings(settings);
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
