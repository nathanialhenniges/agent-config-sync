/**
 * acs doctor command
 *
 * Diagnoses the acs setup without changing anything: config validity, target
 * capability mismatches (a synced surface a target can't accept), drift vs the
 * source, and broken skill symlinks. Exits non-zero when there are errors, so
 * it doubles as a CI health gate.
 */

import { join } from "node:path";
import { cwd } from "node:process";
import chalk from "chalk";
import { Command } from "commander";
import { getAdapter } from "@src/adapters/registry.js";
import { loadConfig } from "@src/core/config-manager.js";
import { loadManifest } from "@src/core/manifest-manager.js";
import {
  validateSymlinkSetup,
  setupSymlinkWithBackup,
  cleanupDirectoryBackup,
  type SymlinkHealthProbes,
} from "@src/core/symlink-sync.js";
import type {
  AcsConfig,
  ConfigLevel,
  SyncConfig,
  ToolName,
} from "@src/types/config.js";
import * as fileOps from "@src/utils/file-ops.js";
import { partitionValidMCPServers } from "@src/utils/mcp-schema.js";
import {
  readSourceConfig,
  calculateSyncDiff,
  executeSyncPlan,
  updateManifestAfterSync,
  type SourceData,
  type SyncOperations,
} from "./sync.js";

export type CheckLevel = "ok" | "warn" | "error";

export interface Check {
  level: CheckLevel;
  message: string;
}

export interface DiagnosticsResult {
  sections: Array<{ title: string; checks: Check[] }>;
  errorCount: number;
  warnCount: number;
}

const ICON: Record<CheckLevel, string> = {
  ok: chalk.green("✓"),
  warn: chalk.yellow("⚠"),
  error: chalk.red("✗"),
};

/** sync_config surface -> adapter capability flag. */
const SURFACE_CAPS: Array<{ key: keyof SyncConfig; cap: string }> = [
  { key: "skills", cap: "skills" },
  { key: "mcp", cap: "mcp" },
  { key: "agents", cap: "agents" },
  { key: "commands", cap: "commands" },
  { key: "instructions", cap: "instructions" },
  { key: "settings", cap: "settings" },
];

/**
 * Pure check: which enabled surfaces are unsupported by which target.
 * Reusable + unit-testable in isolation (constructing adapters does no I/O).
 */
export function checkCapabilities(
  targetTools: string[],
  syncConfig: SyncConfig,
  projectDir: string,
  level: ConfigLevel,
): Check[] {
  const checks: Check[] = [];
  for (const tool of targetTools) {
    const caps = getAdapter({
      tool: tool as AcsConfig["source_tool"] & string,
      baseDir: projectDir,
      level,
    }).getCapabilities() as unknown as Record<string, boolean | undefined>;
    for (const { key, cap } of SURFACE_CAPS) {
      if (syncConfig[key] && !caps[cap]) {
        checks.push({
          level: "warn",
          message: `${tool} does not support '${cap}' (enabled in sync_config) — it will be skipped`,
        });
      }
    }
  }
  if (checks.length === 0) {
    checks.push({
      level: "ok",
      message: "all enabled surfaces are supported by every target",
    });
  }
  return checks;
}

/**
 * Options for {@link runDiagnostics}. All optional; tests inject deterministic
 * symlink probes so health detection does not depend on the host's git state
 * or symlink permissions.
 */
export interface DiagnosticsOptions {
  /** Overrides for the symlink health probes (git-ignore, cross-device, etc). */
  symlinkProbes?: SymlinkHealthProbes;
}

/**
 * Run all diagnostics. Read-only; returns the structured result so callers
 * (the command + tests) decide how to render / exit.
 */
export async function runDiagnostics(
  projectDir: string,
  level: ConfigLevel,
  options: DiagnosticsOptions = {},
): Promise<DiagnosticsResult> {
  const sections: DiagnosticsResult["sections"] = [];

  // 1. Configuration
  let config: AcsConfig | null = null;
  const configChecks: Check[] = [];
  try {
    config = await loadConfig(level, projectDir, projectDir);
    configChecks.push({
      level: "ok",
      message: `${level === "user" ? "~/.acs.json" : ".acs.json"} found and valid`,
    });
    configChecks.push({
      level: "ok",
      message: `source: ${config.source_tool} → targets: ${(config.target_tools ?? []).join(", ")}`,
    });
  } catch (err) {
    configChecks.push({
      level: "error",
      message: err instanceof Error ? err.message : "failed to load config",
    });
  }
  sections.push({ title: "Configuration", checks: configChecks });

  if (config?.source_tool && config.target_tools && config.sync_config) {
    const {
      source_tool: source,
      target_tools: targets,
      sync_config: sync,
    } = config;

    // 2. Capabilities
    sections.push({
      title: "Capabilities",
      checks: checkCapabilities(targets, sync, projectDir, level),
    });

    // 3. Skill inventory and discovery diagnostics.
    if (sync.skills) {
      const skillChecks: Check[] = [
        {
          level: "ok",
          message: `scope: ${level} (${projectDir})`,
        },
      ];
      for (const tool of [...new Set([source, ...targets])]) {
        const adapter = getAdapter({
          tool,
          baseDir: projectDir,
          level,
          ...(process.env.HOME ? { homeDir: process.env.HOME } : {}),
        });
        if (!adapter.discoverSkills) continue;
        const inventory = await adapter.discoverSkills();
        for (const root of inventory.roots) {
          skillChecks.push({
            level: root.deprecated ? "warn" : "ok",
            message: `${root.id}: ${root.kind}, ${root.scope}, ${root.access} at ${root.path}`,
          });
        }
        const legacyCount = inventory.candidates.filter(
          (candidate) => candidate.root.kind === "legacy",
        ).length;
        const readOnlyCount = inventory.candidates.filter(
          (candidate) => candidate.root.access === "read-only",
        ).length;
        const disabledCount = inventory.candidates.filter(
          (candidate) => !candidate.enabled,
        ).length;
        skillChecks.push({
          level: legacyCount > 0 || disabledCount > 0 ? "warn" : "ok",
          message: `${tool}: ${inventory.candidates.length} available, ${inventory.managedCandidates.length} managed, ${readOnlyCount} read-only, ${legacyCount} legacy, ${disabledCount} disabled`,
        });
        for (const diagnostic of inventory.diagnostics) {
          skillChecks.push({
            level: diagnostic.level === "error" ? "error" : "warn",
            message: `${tool}: ${diagnostic.message}`,
          });
        }
        for (const alias of inventory.aliases) {
          skillChecks.push({
            level: "ok",
            message: `${tool}: alias ${alias.name}: ${alias.candidateRefs.join(", ")}`,
          });
        }
        for (const equivalent of inventory.equivalents) {
          skillChecks.push({
            level: "warn",
            message: `${tool}: equivalent copies ${equivalent.name}: ${equivalent.candidateRefs.join(", ")}`,
          });
        }
        for (const conflict of inventory.conflicts) {
          skillChecks.push({
            level: "error",
            message: `${tool}: conflict for ${conflict.name}: ${conflict.candidateRefs.join(", ")}`,
          });
        }
        for (const shadow of inventory.shadowed) {
          skillChecks.push({
            level: "warn",
            message: `${tool}: ${shadow.name} uses ${shadow.effectiveRef}; shadowed ${shadow.candidateRefs.join(", ")}`,
          });
        }
      }
      sections.push({ title: "Skill inventory", checks: skillChecks });
    }

    // 4. Drift vs source
    const driftChecks: Check[] = [];
    try {
      const manifest = await loadManifest(projectDir);
      const sourceData = await readSourceConfig(source, projectDir, level);
      const plan = await calculateSyncDiff(
        sourceData,
        source,
        targets,
        manifest,
        "safe",
        sync,
        projectDir,
        level,
      );
      for (const tool of targets) {
        const d = plan.diffs[tool];
        const pending = d
          ? d.toCreate.length + d.toUpdate.length + d.toDelete.length
          : 0;
        driftChecks.push(
          pending === 0
            ? { level: "ok", message: `${tool}: in sync` }
            : {
                level: "warn",
                message: `${tool}: ${d!.toCreate.length} new, ${d!.toUpdate.length} changed, ${d!.toDelete.length} stale — run \`acs sync\``,
              },
        );
      }
    } catch (err) {
      driftChecks.push({
        level: "error",
        message: `could not compute drift: ${err instanceof Error ? err.message : "unknown"}`,
      });
    }
    sections.push({ title: "Drift (vs source)", checks: driftChecks });

    // 5. Skill symlinks: broken links (errors) + health warnings.
    const linkChecks: Check[] = [];
    const sourceSkillsDir = join(
      projectDir,
      getAdapter({ tool: source, baseDir: projectDir, level }).getSkillsDir(),
    );
    for (const tool of [source, ...targets]) {
      const skillsDir = join(
        projectDir,
        getAdapter({ tool, baseDir: projectDir, level }).getSkillsDir(),
      );
      if (await fileOps.isSymlink(skillsDir)) {
        const dest = await fileOps.resolveSymlink(skillsDir);
        if (!(await fileOps.pathExists(dest))) {
          linkChecks.push({
            level: "error",
            message: `${tool}: skills symlink is broken (→ ${dest})`,
          });
        } else if (tool !== source) {
          // Healthy target symlink → surface non-blocking health warnings.
          const { warnings } = await validateSymlinkSetup(
            sourceSkillsDir,
            skillsDir,
            options.symlinkProbes ?? {},
          );
          for (const w of warnings) {
            linkChecks.push({ level: "warn", message: `${tool}: ${w}` });
          }
        }
      }
    }
    if (linkChecks.length === 0) {
      linkChecks.push({ level: "ok", message: "no broken skill symlinks" });
    }
    sections.push({ title: "Symlinks", checks: linkChecks });
  }

  const all = sections.flatMap((s) => s.checks);
  return {
    sections,
    errorCount: all.filter((c) => c.level === "error").length,
    warnCount: all.filter((c) => c.level === "warn").length,
  };
}

/**
 * Structured report of what `acs doctor --fix` repaired. Returned so callers
 * (the command + tests) can render counts / item names without scraping logs.
 */
export interface FixReport {
  /** Target tools whose drift was reconciled by re-running the minimal sync. */
  syncedTargets: ToolName[];
  /** Total items written across targets (created + updated + deleted). */
  itemsWritten: number;
  /** Tools whose broken skill symlink was repaired (re-pointed to source). */
  repairedSymlinks: ToolName[];
  /** Legacy Codex placements moved to the canonical .agents/skills root. */
  migratedLegacySkills: string[];
  /** Human-readable lines describing each repair performed. */
  details: string[];
}

/**
 * Repair what diagnostics detects: re-run the minimal reconciling sync for any
 * drifted targets (reusing the real sync path: diff → execute → manifest) and
 * repair broken skill symlinks (re-point them at the source skills dir).
 *
 * This is the write-side counterpart to {@link runDiagnostics}; the no-flag
 * `doctor` path never calls it, so plain `doctor` stays read-only.
 */
export async function runDoctorFix(
  projectDir: string,
  level: ConfigLevel,
): Promise<FixReport> {
  const report: FixReport = {
    syncedTargets: [],
    itemsWritten: 0,
    repairedSymlinks: [],
    migratedLegacySkills: [],
    details: [],
  };

  const config = await loadConfig(level, projectDir, projectDir);
  if (!config.source_tool || !config.target_tools || !config.sync_config) {
    return report;
  }

  const source = config.source_tool;
  const targets = config.target_tools;
  const sync = config.sync_config;

  // 1. Legacy Codex migration is explicit because it removes legacy placements.
  if (sync.skills) {
    for (const tool of [...new Set([source, ...targets])]) {
      if (tool !== "codex") continue;
      const adapter = getAdapter({
        tool,
        baseDir: projectDir,
        level,
        ...(process.env.HOME ? { homeDir: process.env.HOME } : {}),
      });
      const inventory = await adapter.discoverSkills?.();
      const destinationRoot = adapter
        .getSkillRoots?.()
        .find(
          (root) =>
            root.access === "read-write" &&
            (root.syncPolicy === "destination" ||
              root.syncPolicy === "source-and-destination"),
        );
      if (!inventory || !destinationRoot) continue;

      for (const legacy of inventory.candidates.filter(
        (candidate) =>
          candidate.root.kind === "legacy" &&
          candidate.root.access === "read-write" &&
          candidate.root.scope === level,
      )) {
        const canonical = inventory.candidates.find(
          (candidate) =>
            candidate.name === legacy.name &&
            candidate.root.id === destinationRoot.id,
        );
        if (canonical && canonical.hash !== legacy.hash) {
          report.details.push(
            `${tool}:${legacy.name}: migration skipped because canonical and legacy content conflict`,
          );
          continue;
        }
        if (!canonical) {
          const result = await adapter.writeSkills([legacy]);
          if (!result.success) {
            report.details.push(
              `${tool}:${legacy.name}: migration failed: ${result.error ?? "unknown error"}`,
            );
            continue;
          }
        }
        await fileOps.remove(legacy.origin.entryPath);
        const id = `${tool}:${legacy.name}`;
        report.migratedLegacySkills.push(id);
        report.details.push(
          `${id}: migrated ${legacy.origin.entryPath} -> ${join(destinationRoot.path, legacy.name)}`,
        );
      }
    }
  }

  // 2. Reconcile drift via the real sync path (safe mode: no destructive prune).
  const manifest = await loadManifest(projectDir);
  const sourceData = await readSourceConfig(source, projectDir, level);
  const plan = await calculateSyncDiff(
    sourceData,
    source,
    targets,
    manifest,
    "safe",
    sync,
    projectDir,
    level,
  );

  const driftedTools = Object.entries(plan.diffs).filter(([, d]) => {
    if (!d) return false;
    return d.toCreate.length + d.toUpdate.length + d.toDelete.length > 0;
  });

  if (driftedTools.length > 0) {
    const results = await executeSyncPlan(plan, sourceData, projectDir, level);
    for (const [toolName, result] of Object.entries(results)) {
      if (!result || !result.success) continue;
      const tool = toolName as ToolName;
      const diff = plan.diffs[tool];
      if (!diff) continue;

      await applyManifestUpdate(diff, sourceData, tool, projectDir, level);

      const written = result.created + result.updated + result.deleted;
      if (written > 0) {
        report.syncedTargets.push(tool);
        report.itemsWritten += written;
        report.details.push(
          `${tool}: synced ${result.created} new, ${result.updated} changed, ${result.deleted} removed`,
        );
      }
    }
  }

  // 3. Repair broken skill symlinks (re-point target → source skills dir).
  if (sync.skills) {
    const sourceSkillsDir = join(
      projectDir,
      getAdapter({ tool: source, baseDir: projectDir, level }).getSkillsDir(),
    );
    for (const tool of targets) {
      const skillsDir = join(
        projectDir,
        getAdapter({ tool, baseDir: projectDir, level }).getSkillsDir(),
      );
      if (!(await fileOps.isSymlink(skillsDir))) continue;
      const dest = await fileOps.resolveSymlink(skillsDir);
      if (await fileOps.pathExists(dest)) continue; // not broken

      // Broken link: re-create it pointing at the (existing) source skills dir.
      try {
        const backup = await setupSymlinkWithBackup(sourceSkillsDir, skillsDir);
        await cleanupDirectoryBackup(backup);
        report.repairedSymlinks.push(tool);
        report.details.push(
          `${tool}: repaired broken skills symlink → ${sourceSkillsDir}`,
        );
      } catch {
        // Could not repair (e.g. missing source) — leave for diagnostics to flag.
      }
    }
  }

  return report;
}

/**
 * Mirror sync's manifest finalization for one target: record only MCP servers
 * that actually pass schema validation (others are silently skipped on write),
 * plus all other item types unchanged.
 */
async function applyManifestUpdate(
  diff: NonNullable<
    Awaited<ReturnType<typeof calculateSyncDiff>>["diffs"][ToolName]
  >,
  sourceData: SourceData,
  tool: ToolName,
  projectDir: string,
  level: ConfigLevel,
): Promise<void> {
  const validMcpNames = new Set(
    partitionValidMCPServers(sourceData.mcpServers).valid.map((s) => s.name),
  );
  const wasWritten = (op: { itemType: string; name: string }): boolean =>
    op.itemType !== "mcp" || validMcpNames.has(op.name);

  const hashFor = (itemType: string, name: string): string => {
    switch (itemType) {
      case "skill":
        return sourceData.skills.find((s) => s.name === name)?.hash ?? "";
      case "mcp":
        return sourceData.mcpServers.find((s) => s.name === name)?.hash ?? "";
      case "agent":
        return sourceData.agents.find((a) => a.name === name)?.hash ?? "";
      case "command":
        return sourceData.commands.find((c) => c.name === name)?.hash ?? "";
      default:
        return "";
    }
  };

  const operations: SyncOperations = {
    created: diff.toCreate.filter(wasWritten).map((op) => ({
      type: op.itemType,
      name: op.name,
      hash: hashFor(op.itemType, op.name),
      ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
    })),
    updated: diff.toUpdate.filter(wasWritten).map((op) => ({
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

  await updateManifestAfterSync(operations, tool, projectDir, level);
}

async function doctorCommand(options: {
  user?: boolean;
  fix?: boolean;
}): Promise<void> {
  const level: ConfigLevel = options.user ? "user" : "project";
  const projectDir = options.user ? process.env.HOME || cwd() : cwd();

  // --fix: repair detected problems first, then report the post-repair state.
  if (options.fix) {
    let report: FixReport | null = null;
    try {
      report = await runDoctorFix(projectDir, level);
    } catch (err) {
      console.error(
        chalk.red(
          `✗ doctor --fix failed: ${err instanceof Error ? err.message : "unknown error"}`,
        ),
      );
    }

    console.log(`\n${chalk.bold("acs doctor --fix")}`);
    if (report && (report.details.length > 0 || report.itemsWritten > 0)) {
      console.log(`\n${chalk.bold("Repaired")}`);
      for (const line of report.details) {
        console.log(`  ${chalk.green("✓")} ${line}`);
      }
      console.log(
        `\n${chalk.green(
          `✓ reconciled ${report.syncedTargets.length} target(s), ${report.itemsWritten} item(s); repaired ${report.repairedSymlinks.length} symlink(s)`,
        )}`,
      );
    } else {
      console.log(chalk.green("\n✓ nothing to repair"));
    }
  }

  const { sections, errorCount, warnCount } = await runDiagnostics(
    projectDir,
    level,
  );

  console.log(`\n${chalk.bold("acs doctor")}`);
  for (const section of sections) {
    console.log(`\n${chalk.bold(section.title)}`);
    for (const c of section.checks) {
      console.log(`  ${ICON[c.level]} ${c.message}`);
    }
  }

  const summary = `${errorCount} error${errorCount === 1 ? "" : "s"}, ${warnCount} warning${warnCount === 1 ? "" : "s"}`;
  console.log(
    `\n${
      errorCount > 0
        ? chalk.red(`✗ ${summary}`)
        : warnCount > 0
          ? chalk.yellow(`⚠ ${summary}`)
          : chalk.green("✓ healthy")
    }\n`,
  );

  if (errorCount > 0) process.exit(1);
}

export function createDoctorCommand(): Command {
  const command = new Command("doctor");
  command
    .description(
      "Diagnose the acs setup (config, capabilities, drift, broken symlinks)",
    )
    .option("--user", "Diagnose the user-level (~/.acs.json) config")
    .option(
      "--fix",
      "Repair detected problems: reconcile drift and fix broken skill symlinks",
    )
    .action(async (options) => {
      await doctorCommand(options);
    });
  return command;
}
