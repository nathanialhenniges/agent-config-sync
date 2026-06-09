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
import type { AcsConfig, ConfigLevel, SyncConfig } from "@src/types/config.js";
import * as fileOps from "@src/utils/file-ops.js";
import { readSourceConfig, calculateSyncDiff } from "./sync.js";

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
 * Run all diagnostics. Read-only; returns the structured result so callers
 * (the command + tests) decide how to render / exit.
 */
export async function runDiagnostics(
  projectDir: string,
  level: ConfigLevel,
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

    // 3. Drift vs source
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

    // 4. Broken skill symlinks
    const linkChecks: Check[] = [];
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

async function doctorCommand(options: { user?: boolean }): Promise<void> {
  const level: ConfigLevel = options.user ? "user" : "project";
  const projectDir = options.user ? process.env.HOME || cwd() : cwd();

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
    .action(async (options) => {
      await doctorCommand(options);
    });
  return command;
}
