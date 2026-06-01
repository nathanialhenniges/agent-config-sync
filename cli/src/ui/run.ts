/**
 * The interactive experience: detect → status board → pick → preview → apply.
 *
 * Bare `vsync` (and `vsync --user`) launch this. It reuses the proven engine:
 * status from surface-status, visual preview from preview, and the actual write
 * via the existing `syncCommand` (so backups/rollback/manifest all still apply).
 *
 * @since fork
 */

import { cwd } from "node:process";
import chalk from "chalk";
import { detectTools } from "@src/commands/init.js";
import { syncCommand } from "@src/commands/sync.js";
import { loadConfig, saveConfig } from "@src/core/config-manager.js";
import type {
  ConfigLevel,
  SyncConfig,
  ToolName,
  VSyncConfig,
} from "@src/types/config.js";
import { confirmApply, pickDirection, pickSurfaces } from "./menu.js";
import { buildPreview, renderPreview } from "./preview.js";
import {
  computeSurfaceStatus,
  type StatusBoard,
  type SurfaceKey,
} from "./surface-status.js";

export async function runInteractive(opts: { user?: boolean }): Promise<void> {
  const level: ConfigLevel = opts.user ? "user" : "project";
  const projectDir = opts.user ? (process.env.HOME ?? cwd()) : cwd();

  console.log(chalk.bold("\n🔁 agent-config-sync\n"));

  // 1. Detect tools
  const detected = await detectTools(projectDir);
  if (detected.length < 2) {
    console.log(
      chalk.yellow("Need at least two AI tools configured to sync between."),
    );
    console.log(
      chalk.gray(
        `Detected: ${detected.join(", ") || "none"}  (${level} scope: ${projectDir})`,
      ),
    );
    return;
  }

  // 2. Direction
  const { source, target } = await pickDirection(detected);

  // 3. Status board
  const board = await computeSurfaceStatus({
    sourceTool: source,
    targetTool: target,
    projectDir,
    level,
  });
  console.log("\n" + renderBoard(board, level) + "\n");

  // 4. Pick surfaces
  const chosen = await pickSurfaces(board);
  if (chosen.length === 0) {
    console.log(chalk.gray("\nNothing selected — done."));
    return;
  }

  // 5. Visual preview
  const previews = await buildPreview({
    sourceTool: source,
    targetTool: target,
    projectDir,
    level,
    surfaces: chosen,
  });
  console.log("\n" + chalk.bold("Preview of changes") + "\n");
  console.log(renderPreview(previews));
  console.log("");

  // 6. Confirm
  if (!(await confirmApply())) {
    console.log(chalk.gray("Cancelled — nothing was written."));
    return;
  }

  // 7. Persist the choice and apply through the proven sync path
  await persistChoices({ source, target, chosen, level, projectDir });
  console.log(chalk.bold("\nApplying…"));
  await syncCommand({ yes: true, user: level === "user" });
}

/** Render the surface status board for a source→target direction. */
export function renderBoard(board: StatusBoard, level: ConfigLevel): string {
  const header = `${chalk.cyan(board.sourceTool)} ${chalk.dim("→")} ${chalk.cyan(
    board.targetTool,
  )}  ${chalk.gray(`(${level} scope)`)}`;
  const width = Math.max(...board.surfaces.map((s) => s.label.length));
  const rows = board.surfaces.map((s) => {
    const label = s.label.padEnd(width);
    let badge: string;
    switch (s.state) {
      case "differs":
        badge = chalk.yellow(
          `✗ ${s.diffCount} change${s.diffCount === 1 ? "" : "s"}`,
        );
        break;
      case "in-sync":
        badge = chalk.green("✓ in sync");
        break;
      case "empty":
        badge = chalk.gray("· nothing yet");
        break;
      default:
        badge = chalk.gray(`— n/a for ${board.targetTool}`);
    }
    return `  ${label}   ${badge}`;
  });
  return [header, "", ...rows].join("\n");
}

function surfacesToSyncConfig(chosen: SurfaceKey[]): SyncConfig {
  const has = (k: SurfaceKey) => chosen.includes(k);
  return {
    skills: has("skills"),
    mcp: has("mcp"),
    agents: has("agents"),
    commands: has("commands"),
    instructions: has("instructions"),
    settings: has("settings"),
  };
}

async function persistChoices(p: {
  source: ToolName;
  target: ToolName;
  chosen: SurfaceKey[];
  level: ConfigLevel;
  projectDir: string;
}): Promise<void> {
  // For user scope, preserve the language preference stored in the same file.
  let language: VSyncConfig["language"];
  if (p.level === "user") {
    try {
      language = (await loadConfig("user", p.projectDir)).language;
    } catch {
      // no existing user config
    }
  }

  const config: VSyncConfig = {
    version: "1.0.0",
    level: p.level,
    source_tool: p.source,
    target_tools: [p.target],
    sync_config: surfacesToSyncConfig(p.chosen),
    // Copy skills (predictable, each tool owns its dir); also prevents the
    // engine's first-run symlink prompt from interrupting the UI flow.
    use_symlinks_for_skills: false,
    ...(language ? { language } : {}),
  };
  await saveConfig(config, p.level, p.projectDir);
}
