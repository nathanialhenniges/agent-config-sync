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
 * tests, previews, or any UI shell. Successful collection writes are finalized
 * into the manifest so later prune operations have placement ownership.
 *
 * @since fork
 */

import {
  calculateSyncDiff,
  executeSyncPlan,
  readSourceConfig,
  updateManifestAfterSync,
  type SourceData,
  type SyncOperations,
} from "@src/commands/sync.js";
import {
  syncExtraSurfaces,
  type SurfaceOutcome,
} from "@src/core/extra-surfaces.js";
import { loadManifest } from "@src/core/manifest-manager.js";
import type { ConfigLevel, SyncConfig, ToolName } from "@src/types/config.js";
import type { Manifest } from "@src/types/manifest.js";
import type { SyncPlan } from "@src/types/plan.js";
import type { SurfaceKey } from "@src/ui/surface-status.js";
import { SkillConflictError } from "@src/utils/errors.js";
import { partitionValidMCPServers } from "@src/utils/mcp-schema.js";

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

/** Immutable collection plan and source snapshot used by preview and execute. */
export interface PreparedDirectionalRun {
  run: DirectionalRun;
  syncConfig: SyncConfig;
  sourceData: SourceData;
  manifest: Manifest;
  plan: SyncPlan;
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
export async function prepareDirectional(
  run: DirectionalRun,
): Promise<PreparedDirectionalRun> {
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

  return { run, syncConfig, sourceData, manifest, plan };
}

/** Execute a previously prepared plan without resolving source items again. */
export async function applyPreparedDirectional(
  prepared: PreparedDirectionalRun,
): Promise<RunResult> {
  const { run, syncConfig, sourceData, manifest, plan } = prepared;
  const results = await executeSyncPlan(
    plan,
    sourceData,
    run.projectDir,
    run.level,
  );
  const targetResult = results[run.target];
  const diff = plan.diffs[run.target];
  if (targetResult?.success && diff) {
    const validMcpNames = new Set(
      partitionValidMCPServers(sourceData.mcpServers).valid.map(
        (server) => server.name,
      ),
    );
    const wasWritten = (itemType: string, name: string): boolean =>
      itemType !== "mcp" || validMcpNames.has(name);
    const hashFor = (itemType: string, name: string): string => {
      const collections = {
        skill: sourceData.skills,
        mcp: sourceData.mcpServers,
        agent: sourceData.agents,
        command: sourceData.commands,
      };
      return (
        collections[itemType as keyof typeof collections].find(
          (item) => item.name === name,
        )?.hash ?? ""
      );
    };
    const operations: SyncOperations = {
      created: diff.toCreate
        .filter((op) => wasWritten(op.itemType, op.name))
        .map((op) => ({
          type: op.itemType,
          name: op.name,
          hash: hashFor(op.itemType, op.name),
          ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
        })),
      updated: diff.toUpdate
        .filter((op) => wasWritten(op.itemType, op.name))
        .map((op) => ({
          type: op.itemType,
          name: op.name,
          hash: hashFor(op.itemType, op.name),
          ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
        })),
      deleted: diff.toDelete.map((op) => ({
        type: op.itemType,
        name: op.name,
      })),
    };
    await updateManifestAfterSync(
      operations,
      run.target,
      run.projectDir,
      run.level,
    );
  }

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

export async function applyDirectional(
  run: DirectionalRun,
): Promise<RunResult> {
  return applyPreparedDirectional(await prepareDirectional(run));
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
    if (additive.includes("skills")) {
      const definitions = new Map<
        string,
        Array<{ tool: ToolName; hash: string }>
      >();
      for (const tool of run.tools) {
        const data = await readSourceConfig(tool, run.projectDir, run.level);
        for (const skill of data.skills) {
          const entries = definitions.get(skill.name) ?? [];
          entries.push({ tool, hash: skill.hash });
          definitions.set(skill.name, entries);
        }
      }
      for (const [name, entries] of definitions) {
        if (new Set(entries.map((entry) => entry.hash)).size > 1) {
          throw new SkillConflictError(
            name,
            entries.map((entry) => entry.tool),
            "convergence",
          );
        }
      }
    }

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
