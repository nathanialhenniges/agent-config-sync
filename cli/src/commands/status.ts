/**
 * acs status command
 * Display sync status and configuration info
 */

import { homedir } from "node:os";
import { relative } from "node:path";
import { cwd } from "node:process";
import chalk from "chalk";
import { Command } from "commander";
import ora from "ora";
import { getConfigPath } from "@src/core/config-manager.js";
import {
  syncExtraSurfaces,
  type SurfaceOutcome,
} from "@src/core/extra-surfaces.js";
import { loadManifest, getManifestPath } from "@src/core/manifest-manager.js";
import { syncModuleInstructions } from "@src/core/module-sync.js";
import type { AcsConfig, ConfigLevel, SyncMode } from "@src/types/config.js";
import type { Manifest, ItemType } from "@src/types/manifest.js";
import type { SyncPlan } from "@src/types/plan.js";
import { ensureConfig } from "@src/utils/config-initializer.js";
import { pathExists } from "@src/utils/file-ops.js";
import { t } from "@src/utils/i18n.js";
import { readSourceConfig, calculateSyncDiff } from "./sync.js";

/**
 * Time constants for relative time formatting
 */
const TIME_THRESHOLDS = {
  /** Minutes in an hour */
  MINUTES_PER_HOUR: 60,
  /** Hours in a day */
  HOURS_PER_DAY: 24,
} as const;

/**
 * Status display data
 */
export interface StatusData {
  config: AcsConfig;
  manifest: Manifest;
  skillCount: number;
  mcpCount: number;
  pendingChanges: boolean;
}

/** One target tool's pending operations in a status report. */
export interface ToolDrift {
  inSync: boolean;
  create: { itemType: ItemType; name: string }[];
  update: { itemType: ItemType; name: string }[];
  delete: { itemType: ItemType; name: string }[];
}

/**
 * Drift on the "extra" surfaces that don't flow through the collection
 * diff/manifest engine: instruction files (CLAUDE.md / AGENTS.md / GEMINI.md),
 * settings/permissions, and monorepo module instruction replication.
 *
 * `wouldWrite` is the de-duplicated list of files a `acs sync` would (over)write
 * for these surfaces. `checked` records whether any extra surface was evaluated
 * at all (false when none are enabled in `sync_config`).
 */
export interface SurfaceDrift {
  checked: boolean;
  wouldWrite: string[];
}

/**
 * Machine-readable status report — the stable contract emitted by
 * `acs status --json`. `inSync` is true iff no target has any pending
 * create/update/delete operation AND no extra surface (instructions /
 * settings / modules) would be written by a sync.
 */
export interface StatusReport {
  level: ConfigLevel;
  source: string;
  targets: string[];
  inSync: boolean;
  lastSynced: string | null;
  summary: { create: number; update: number; delete: number };
  tools: Record<string, ToolDrift>;
  surfaces: SurfaceDrift;
}

/**
 * Reduce a set of dry-run extra-surface outcomes to the de-duplicated list of
 * files a real sync would write. Pure helper — no I/O.
 *
 * @param outcomes - dry-run `SurfaceOutcome`s from `syncExtraSurfaces` and/or
 *   `syncModuleInstructions`
 */
export function collectWouldWrite(outcomes: SurfaceOutcome[]): string[] {
  const files = new Set<string>();
  for (const outcome of outcomes) {
    if (outcome.skipped) continue;
    for (const file of outcome.written) files.add(file);
  }
  return [...files].sort();
}

/**
 * Build a machine-readable status report from a computed sync plan.
 *
 * Kept pure: the extra-surface dry-run is performed by the caller and folded in
 * via `surfaces` so this function does no I/O.
 *
 * @param config - resolved acs configuration
 * @param manifest - current manifest (for `lastSynced`)
 * @param plan - sync plan produced by `calculateSyncDiff`
 * @param surfaces - extra-surface drift (instructions/settings/modules). Omit
 *   when no extra surface is enabled; defaults to "not checked, nothing to
 *   write".
 */
export function buildStatusReport(
  config: AcsConfig,
  manifest: Manifest,
  plan: SyncPlan,
  surfaces: SurfaceDrift = { checked: false, wouldWrite: [] },
): StatusReport {
  const tools: Record<string, ToolDrift> = {};
  let create = 0;
  let update = 0;
  let del = 0;

  for (const tool of config.target_tools ?? []) {
    const diff = plan.diffs[tool];
    const c = (diff?.toCreate ?? []).map((o) => ({
      itemType: o.itemType,
      name: o.name,
    }));
    const u = (diff?.toUpdate ?? []).map((o) => ({
      itemType: o.itemType,
      name: o.name,
    }));
    const d = (diff?.toDelete ?? []).map((o) => ({
      itemType: o.itemType,
      name: o.name,
    }));
    create += c.length;
    update += u.length;
    del += d.length;
    tools[tool] = {
      inSync: c.length + u.length + d.length === 0,
      create: c,
      update: u,
      delete: d,
    };
  }

  const collectionsInSync = create + update + del === 0;
  const surfacesInSync = surfaces.wouldWrite.length === 0;

  return {
    level: config.level,
    source: config.source_tool ?? "",
    targets: config.target_tools ?? [],
    inSync: collectionsInSync && surfacesInSync,
    lastSynced: manifest.last_synced || null,
    summary: { create, update, delete: del },
    tools,
    surfaces,
  };
}

/**
 * Format relative time from timestamp
 *
 * @param timestamp - ISO 8601 timestamp
 * @returns Formatted relative time string
 */
function formatRelativeTime(timestamp: string): string {
  if (!timestamp) return t("commands.status.neverSynced");

  const now = new Date();
  const then = new Date(timestamp);
  const diffMs = now.getTime() - then.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  let relative = "";
  if (diffMins < 1) {
    relative = t("commands.status.timeJustNow");
  } else if (diffMins < TIME_THRESHOLDS.MINUTES_PER_HOUR) {
    relative = t("commands.status.timeMinutesAgo", {
      minutes: diffMins,
      plural: diffMins === 1 ? "" : "s",
    });
  } else if (diffHours < TIME_THRESHOLDS.HOURS_PER_DAY) {
    relative = t("commands.status.timeHoursAgo", {
      hours: diffHours,
      plural: diffHours === 1 ? "" : "s",
    });
  } else {
    relative = t("commands.status.timeDaysAgo", {
      days: diffDays,
      plural: diffDays === 1 ? "" : "s",
    });
  }

  const dateStr = then.toISOString().replace("T", " ").substring(0, 19);
  return `${dateStr} (${relative})`;
}

/**
 * Format status output
 *
 * @param data - Status data
 * @returns Formatted status string
 */
export function formatStatus(data: StatusData): string {
  const lines: string[] = [];

  // Header
  const levelLabel =
    data.config.level === "user"
      ? t("commands.status.levelUser")
      : t("commands.status.levelProject");
  lines.push("");
  lines.push(chalk.bold(t("commands.status.title", { level: levelLabel })));
  lines.push("━".repeat(60));
  lines.push("");

  // Configuration info
  lines.push(
    chalk.cyan(`${t("commands.status.sourceTool")}:       `) +
      data.config.source_tool!,
  );
  lines.push(
    chalk.cyan(`${t("commands.status.targetTools")}:      `) +
      data.config.target_tools!.join(", "),
  );

  const lastSync = data.manifest.last_synced
    ? formatRelativeTime(data.manifest.last_synced)
    : t("commands.status.neverSynced");
  lines.push(
    chalk.cyan(`${t("commands.status.lastSync")}:         `) + lastSync,
  );

  lines.push(
    chalk.cyan(`${t("commands.status.configuration")}:     `) +
      (data.config.level === "user" ? "~/.acs.json" : ".acs.json"),
  );

  // Show manifest path relative to home directory
  const manifestPath = getManifestPath();
  const home = homedir();
  const displayPath = manifestPath.startsWith(home)
    ? `~/${relative(home, manifestPath)}`
    : manifestPath;

  lines.push(
    chalk.cyan(`${t("commands.status.manifest")}:          `) + displayPath,
  );
  lines.push("");

  // Synced items count
  lines.push(chalk.bold(t("commands.status.syncedItems")));
  lines.push(
    `  ${t("commands.status.skillsLabel")}:          ${t("commands.status.itemsCount", { count: data.skillCount })}`,
  );
  lines.push(
    `  ${t("commands.status.mcpLabel")}:     ${t("commands.status.itemsCount", { count: data.mcpCount })}`,
  );
  lines.push("");

  // Tool status
  lines.push(chalk.bold(t("commands.status.toolStatus")));
  lines.push(
    chalk.green(
      `  ✓ ${data.config.source_tool!}    ${t("commands.status.sourceIndicator")}`,
    ),
  );

  for (const tool of data.config.target_tools!) {
    lines.push(
      chalk.green(`  ✓ ${tool}         ${t("commands.status.syncedUpToDate")}`),
    );
  }
  lines.push("");

  // Health
  lines.push(chalk.bold(t("commands.status.health")));
  if (data.pendingChanges) {
    lines.push(chalk.yellow(`  ⚠ ${t("commands.status.pendingChanges")}`));
    lines.push("");
    lines.push(chalk.blue(t("commands.status.runPlanToSee")));
  } else {
    lines.push(chalk.green(`  ✓ ${t("commands.status.allUpToDate")}`));
    lines.push(chalk.green(`  ✓ ${t("commands.status.noChanges")}`));
    lines.push("");
    lines.push(chalk.gray(t("commands.status.runPlanToSee")));
  }
  lines.push("");

  return lines.join("\n");
}

/**
 * Compute extra-surface drift (instructions / settings / modules) without
 * writing anything. Runs the same engines `acs sync` uses, in dry-run mode,
 * and folds the would-write files into a `SurfaceDrift`. Returns a
 * "not checked" drift when no extra surface is enabled.
 *
 * @param config - resolved acs configuration (fields validated by ensureConfig)
 * @param projectDir - project (or user) directory the sync targets
 */
async function computeSurfaceDrift(
  config: AcsConfig,
  projectDir: string,
): Promise<SurfaceDrift> {
  const extrasEnabled = Boolean(
    config.sync_config?.instructions || config.sync_config?.settings,
  );
  const modulesEnabled = Boolean(
    config.modules?.length && config.sync_config?.instructions,
  );

  if (!extrasEnabled && !modulesEnabled) {
    return { checked: false, wouldWrite: [] };
  }

  const outcomes: SurfaceOutcome[] = [];

  if (extrasEnabled) {
    outcomes.push(
      ...(await syncExtraSurfaces({
        sourceTool: config.source_tool!,
        targetTools: config.target_tools!,
        projectDir,
        level: config.level,
        syncConfig: config.sync_config!,
        dryRun: true,
      })),
    );
  }

  if (modulesEnabled) {
    outcomes.push(
      ...(await syncModuleInstructions({
        sourceTool: config.source_tool!,
        targetTools: config.target_tools!,
        projectDir,
        level: config.level,
        modules: config.modules!,
        dryRun: true,
      })),
    );
  }

  return { checked: true, wouldWrite: collectWouldWrite(outcomes) };
}

/**
 * Run status command
 *
 * @param options - Command options
 */
async function statusCommand(options: {
  user?: boolean;
  json?: boolean;
  exitCode?: boolean;
  prune?: boolean;
}): Promise<void> {
  // In JSON mode keep stdout clean (only the report) — suppress spinners.
  const quiet = options.json ?? false;
  const projectDir = options.user ? process.env.HOME || cwd() : cwd();

  // In JSON / CI mode we must NEVER enter the interactive auto-init flow that
  // ensureConfig triggers on a missing config — it would hang on a prompt or
  // corrupt the JSON on stdout. Detect the missing config up front and emit a
  // JSON error instead.
  if (options.json) {
    const level: ConfigLevel = options.user ? "user" : "project";
    const configPath = getConfigPath(level, projectDir);
    if (!(await pathExists(configPath))) {
      console.log(
        JSON.stringify({
          error: `Configuration file not found: ${configPath}. Run 'acs init' first.`,
        }),
      );
      process.exitCode = 1;
      return;
    }
  }

  const mode: SyncMode = options.prune ? "prune" : "safe";

  try {
    // Load configuration (with auto-init if needed)
    const spinner = quiet
      ? undefined
      : ora(t("commands.status.loadingConfig")).start();
    const config = await ensureConfig(projectDir, options.user || false, {
      ...(spinner ? { spinner } : {}),
      requireFields: ["source_tool", "target_tools", "sync_config"],
    });
    if (spinner) spinner.succeed(t("commands.status.configLoaded"));
    // Config fields are guaranteed by ensureConfig validation

    // Load manifest
    const manifest = await loadManifest(projectDir);

    // Count synced items
    const items = Object.values(manifest.items);
    const skillCount = items.filter((item) => item.type === "skill").length;
    const mcpCount = items.filter((item) => item.type === "mcp").length;

    // Check for pending changes
    const checkSpinner = quiet
      ? undefined
      : ora(t("commands.status.checkingChanges")).start();
    const sourceData = await readSourceConfig(
      config.source_tool!,
      projectDir,
      config.level,
    );
    const plan = await calculateSyncDiff(
      sourceData,
      config.source_tool!,
      config.target_tools!,
      manifest,
      mode,
      config.sync_config!,
      projectDir,
      config.level,
      config.filters,
    );
    // Extra surfaces (instructions/settings/modules) don't flow through the
    // collection diff, so evaluate them (dry-run) and fold into the gate.
    const surfaces = await computeSurfaceDrift(config, projectDir);
    if (checkSpinner) checkSpinner.stop();

    const report = buildStatusReport(config, manifest, plan, surfaces);

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        formatStatus({
          config,
          manifest,
          skillCount,
          mcpCount,
          pendingChanges: !report.inSync,
        }),
      );
    }

    // Opt-in CI gate: non-zero exit when any target (or extra surface) is out
    // of sync. Set exitCode (don't call process.exit) so buffered stdout has a
    // chance to flush before the process ends.
    if (options.exitCode && !report.inSync) {
      process.exitCode = 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      console.log(JSON.stringify({ error: message }));
    } else {
      console.error(chalk.red(`\n❌ ${t("common.error")}: ${message}\n`));
    }
    process.exitCode = 1;
  }
}

export function createStatusCommand(): Command {
  const command = new Command("status");

  command
    .description(t("commands.status.description"))
    .option("--user", t("commands.status.userLevelOption"))
    .option("--json", "Output a machine-readable JSON report")
    .option(
      "--exit-code",
      "Exit with code 1 if any target is out of sync (CI drift gate)",
    )
    .option(
      "--prune",
      "Evaluate drift in prune mode (also count items that would be deleted)",
    )
    .action(async (options) => {
      await statusCommand(options);
    });

  return command;
}
