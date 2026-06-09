/**
 * Pure, composable sync runner used by the interactive dream-UI.
 *
 * This module is a thin orchestration layer on top of the existing collection
 * engine (`sync.ts`) and the extra-surface engine (`extra-surfaces.ts`). It
 * exposes two operations expressed in surface terms:
 *
 * - `applyDirectional`: sync a chosen set of surfaces from one source tool into
 *   one target tool (optionally restricted to specific item names).
 * - `converge`: bring a group of tools to a shared state — additive surfaces
 *   (skills/mcp/commands/agents) are unioned across every ordered pair, while
 *   single-state surfaces (instructions/settings) are pushed from one winner.
 *
 * It performs NO prompting and NO console output, so it is safe to call from
 * tests, previews, or any UI shell. Manifest finalize is intentionally skipped:
 * the manifest is only an optimization, and `executeSyncPlan` already handles
 * backups/rollback.
 *
 * @since fork
 */

import {
  calculateSyncDiff,
  executeSyncPlan,
  readSourceConfig,
  type SourceData,
} from "@src/commands/sync.js";
import {
  syncExtraSurfaces,
  type SurfaceOutcome,
} from "@src/core/extra-surfaces.js";
import { loadManifest } from "@src/core/manifest-manager.js";
import type { ConfigLevel, SyncConfig, ToolName } from "@src/types/config.js";
import type { SurfaceKey } from "@src/ui/surface-status.js";

/**
 * Per-surface item-name allow-lists. Omitting a surface means "include all"
 * items of that surface; providing an array restricts to those names.
 */
export interface SurfaceSelection {
  skills?: string[];
  mcp?: string[];
  commands?: string[];
  agents?: string[];
}

/** A single source -> target run over a chosen set of surfaces. */
export interface DirectionalRun {
  source: ToolName;
  target: ToolName;
  projectDir: string;
  level: ConfigLevel;
  surfaces: SurfaceKey[];
  selection?: SurfaceSelection;
  /**
   * Override conflict detection for instructions/settings: overwrite a target
   * that diverged from the recorded BASE since the last sync. @since fork
   */
  force?: boolean;
}

/** Result of one directional run. */
export interface RunResult {
  source: ToolName;
  target: ToolName;
  created: number;
  updated: number;
  deleted: number;
  surfaceOutcomes: SurfaceOutcome[];
  warnings: string[];
}

/** Converge a group of tools to a shared state over a set of surfaces. */
export interface ConvergeRun {
  tools: ToolName[];
  projectDir: string;
  level: ConfigLevel;
  surfaces: SurfaceKey[];
  /** Tool whose instructions/settings win; defaults to `tools[0]`. */
  settingsWinner?: ToolName;
  /**
   * Override conflict detection for the single-state (instructions/settings)
   * push: overwrite targets that diverged from the recorded BASE. @since fork
   */
  force?: boolean;
}

/** Surfaces that accumulate by union (named, hashed collections). */
const ADDITIVE_SURFACES = ["skills", "mcp", "commands", "agents"] as const;
/** Surfaces that hold a single value pushed from one winner. */
const SINGLE_STATE_SURFACES = ["instructions", "settings"] as const;

/** Map a chosen surface set into the boolean `SyncConfig` shape. */
function toSyncConfig(surfaces: SurfaceKey[]): SyncConfig {
  const has = (k: SurfaceKey): boolean => surfaces.includes(k);
  return {
    skills: has("skills"),
    mcp: has("mcp"),
    agents: has("agents"),
    commands: has("commands"),
    instructions: has("instructions"),
    settings: has("settings"),
  };
}

/**
 * Restrict source collections to the names listed in `selection`. A surface
 * with an undefined entry is left untouched (include all).
 */
function applySelection(
  data: SourceData,
  selection: SurfaceSelection | undefined,
): SourceData {
  if (!selection) return data;
  const filterByNames = <T extends { name: string }>(
    items: T[],
    names: string[] | undefined,
  ): T[] => (names ? items.filter((item) => names.includes(item.name)) : items);

  return {
    skills: filterByNames(data.skills, selection.skills),
    mcpServers: filterByNames(data.mcpServers, selection.mcp),
    agents: filterByNames(data.agents, selection.agents),
    commands: filterByNames(data.commands, selection.commands),
  };
}

/**
 * Sync the chosen surfaces from one tool into another.
 *
 * Composes the existing engines: `readSourceConfig` -> (selection filter) ->
 * `calculateSyncDiff` (safe mode) -> `executeSyncPlan` for collections, then
 * `syncExtraSurfaces` for instructions/settings when those surfaces are chosen.
 */
export async function applyDirectional(
  run: DirectionalRun,
): Promise<RunResult> {
  const syncConfig = toSyncConfig(run.surfaces);

  const rawSource = await readSourceConfig(
    run.source,
    run.projectDir,
    run.level,
  );
  const sourceData = applySelection(rawSource, run.selection);

  const manifest = await loadManifest(run.projectDir);
  const plan = await calculateSyncDiff(
    sourceData,
    run.source,
    [run.target],
    manifest,
    "safe",
    syncConfig,
    run.projectDir,
    run.level,
  );
  const results = await executeSyncPlan(
    plan,
    sourceData,
    run.projectDir,
    run.level,
  );

  const wantsExtras =
    run.surfaces.includes("instructions") || run.surfaces.includes("settings");
  const surfaceOutcomes = wantsExtras
    ? await syncExtraSurfaces({
        sourceTool: run.source,
        targetTools: [run.target],
        projectDir: run.projectDir,
        level: run.level,
        syncConfig,
        // The loaded manifest is the 3-way BASE for instruction/settings
        // conflict detection.
        manifest,
        ...(run.force ? { force: true } : {}),
      })
    : [];

  const targetResult = results[run.target];
  return {
    source: run.source,
    target: run.target,
    created: targetResult?.created ?? 0,
    updated: targetResult?.updated ?? 0,
    deleted: targetResult?.deleted ?? 0,
    surfaceOutcomes,
    warnings: surfaceOutcomes.flatMap((o) => o.warnings),
  };
}

/**
 * Bring a group of tools to a shared state.
 *
 * Additive surfaces are unioned by running every ordered pair (a -> b) in safe
 * mode, which converges all tools to the union of those collections.
 * Single-state surfaces are pushed from one winner to every other tool.
 */
export async function converge(run: ConvergeRun): Promise<RunResult[]> {
  const additive = run.surfaces.filter(
    (s): s is (typeof ADDITIVE_SURFACES)[number] =>
      (ADDITIVE_SURFACES as readonly SurfaceKey[]).includes(s),
  );
  const singleState = run.surfaces.filter(
    (s): s is (typeof SINGLE_STATE_SURFACES)[number] =>
      (SINGLE_STATE_SURFACES as readonly SurfaceKey[]).includes(s),
  );

  const results: RunResult[] = [];

  // Additive: union every collection across all ordered, distinct pairs.
  if (additive.length > 0) {
    for (const source of run.tools) {
      for (const target of run.tools) {
        if (source === target) continue;
        results.push(
          await applyDirectional({
            source,
            target,
            projectDir: run.projectDir,
            level: run.level,
            surfaces: additive,
          }),
        );
      }
    }
  }

  // Single-state: push from the winner to every other tool.
  if (singleState.length > 0) {
    const winner = run.settingsWinner ?? run.tools[0];
    if (winner) {
      for (const target of run.tools) {
        if (target === winner) continue;
        results.push(
          await applyDirectional({
            source: winner,
            target,
            projectDir: run.projectDir,
            level: run.level,
            surfaces: singleState,
            ...(run.force ? { force: true } : {}),
          }),
        );
      }
    }
  }

  return results;
}
