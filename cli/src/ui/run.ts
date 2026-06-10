/**
 * The interactive experience, overview-first: detect → overview → action →
 * (per-direction board → pick surfaces → pick items → preview → apply) or
 * (converge everything).
 *
 * Bare `acs` (and `acs --user`) launch this. It reads via surface-status /
 * overview / preview and writes via the sync-runner (which handles backups and
 * rollback) — this module only orchestrates the prompts.
 *
 * @since fork
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cwd } from "node:process";
import chalk from "chalk";
import { detectTools } from "@src/commands/init.js";
import {
  applyPreparedDirectional,
  converge,
  prepareDirectional,
  type RunResult,
  type SurfaceSelection,
} from "@src/core/sync-runner.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import {
  actionMenu,
  confirmApply,
  pickItems,
  pickSurfaces,
  pickWinner,
} from "./menu.js";
import { computeOverview, renderOverview } from "./overview.js";
import { buildPreview, renderPreview } from "./preview.js";
import {
  computeSurfaceStatus,
  SURFACE_LABELS,
  type StatusBoard,
  type SurfaceKey,
} from "./surface-status.js";

/** Collection surfaces support item-level selection; the rest are whole-file. */
const COLLECTION_KEYS = ["skills", "mcp", "commands", "agents"] as const;
type CollectionKey = (typeof COLLECTION_KEYS)[number];

function isCollectionKey(key: SurfaceKey): key is CollectionKey {
  return (COLLECTION_KEYS as readonly SurfaceKey[]).includes(key);
}

export interface InteractiveContext {
  level: ConfigLevel;
  projectDir: string;
  scopeLabel: "user" | "project" | "directory";
}

export function resolveInteractiveContext(params: {
  user?: boolean;
  cwd: string;
  home?: string;
}): InteractiveContext {
  const currentDir = resolve(params.cwd);
  const homeDir = params.home ? resolve(params.home) : undefined;

  if (params.user || (homeDir !== undefined && currentDir === homeDir)) {
    return {
      level: "user",
      projectDir: homeDir ?? currentDir,
      scopeLabel: "user",
    };
  }

  let cursor = currentDir;
  while (true) {
    if (existsSync(join(cursor, ".git"))) {
      return {
        level: "project",
        projectDir: currentDir,
        scopeLabel: "project",
      };
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  return {
    level: "project",
    projectDir: currentDir,
    scopeLabel: "directory",
  };
}

export async function runInteractive(opts: { user?: boolean }): Promise<void> {
  const { level, projectDir, scopeLabel } = resolveInteractiveContext({
    cwd: cwd(),
    ...(opts.user !== undefined ? { user: opts.user } : {}),
    ...(process.env.HOME ? { home: process.env.HOME } : {}),
  });

  console.log("");

  // 1. Detect tools
  const detected = await detectTools(projectDir);
  if (detected.length < 2) {
    console.log(
      chalk.yellow("Need at least two AI tools configured to sync between."),
    );
    console.log(
      chalk.gray(
        `Detected: ${detected.join(", ") || "none"}  (${scopeLabel} scope: ${projectDir})`,
      ),
    );
    return;
  }

  // 2. Overview — the first thing shown
  const overview = await computeOverview({
    tools: detected,
    projectDir,
    level,
    scopeLabel,
    ...(process.env.HOME ? { homeDir: process.env.HOME } : {}),
  });
  console.log(renderOverview(overview) + "\n");

  // 3. Action
  const action = await actionMenu(detected);
  if (action.kind === "quit") return;
  if (action.kind === "update") {
    await runUpdate(action.source, action.target, projectDir, level);
    return;
  }
  await runConverge(detected, projectDir, level);
}

/** Single-direction flow: board → surfaces → items → preview → apply. */
async function runUpdate(
  source: ToolName,
  target: ToolName,
  projectDir: string,
  level: ConfigLevel,
): Promise<void> {
  const board = await computeSurfaceStatus({
    sourceTool: source,
    targetTool: target,
    projectDir,
    level,
  });
  console.log("\n" + renderBoard(board, level) + "\n");

  const surfaces = await pickSurfaces(board);
  if (surfaces.length === 0) {
    console.log(chalk.gray("\nNothing selected — done."));
    return;
  }

  // Item-level selection for the chosen collection surfaces.
  const selection = await pickSelection(
    source,
    target,
    projectDir,
    level,
    surfaces,
  );

  const prepared = await prepareDirectional({
    source,
    target,
    projectDir,
    level,
    surfaces,
    selection,
  });
  const previews = await buildPreview({
    sourceTool: source,
    targetTool: target,
    projectDir,
    level,
    surfaces,
    selection,
    prepared,
  });
  console.log("\n" + chalk.bold("Preview of changes") + "\n");
  console.log(renderPreview(previews));
  console.log("");

  if (!(await confirmApply())) {
    console.log(chalk.gray("Cancelled — nothing was written."));
    return;
  }

  console.log(chalk.bold("\nApplying…"));
  const res = await applyPreparedDirectional(prepared);
  console.log(renderRunSummary(res));
}

/**
 * Offer item-level selection for each chosen collection surface, deriving the
 * candidate names from the preview's add/change/remove lines. Surfaces left out
 * of the returned selection are synced whole (per the sync-runner contract).
 */
async function pickSelection(
  source: ToolName,
  target: ToolName,
  projectDir: string,
  level: ConfigLevel,
  surfaces: SurfaceKey[],
): Promise<SurfaceSelection> {
  const selection: SurfaceSelection = {};
  for (const key of surfaces) {
    if (!isCollectionKey(key)) continue;
    const [preview] = await buildPreview({
      sourceTool: source,
      targetTool: target,
      projectDir,
      level,
      surfaces: [key],
    });
    const names = (preview?.lines ?? [])
      .filter(
        (l) => l.kind === "add" || l.kind === "change" || l.kind === "remove",
      )
      .map((l) => l.text);
    if (names.length === 0) continue;
    selection[key] = await pickItems(SURFACE_LABELS[key], names);
  }
  return selection;
}

/** Converge flow: pick surfaces over the first pair → winner → apply. */
async function runConverge(
  tools: ToolName[],
  projectDir: string,
  level: ConfigLevel,
): Promise<void> {
  const board = await computeSurfaceStatus({
    sourceTool: tools[0]!,
    targetTool: tools[1]!,
    projectDir,
    level,
  });
  const surfaces = await pickSurfaces(board);
  if (surfaces.length === 0) {
    console.log(chalk.gray("\nNothing selected — done."));
    return;
  }

  let settingsWinner: ToolName | undefined;
  if (surfaces.includes("settings") || surfaces.includes("instructions")) {
    settingsWinner = await pickWinner(tools);
  }

  if (!(await confirmApply())) {
    console.log(chalk.gray("Cancelled — nothing was written."));
    return;
  }

  console.log(chalk.bold("\nConverging…"));
  const results = await converge({
    tools,
    projectDir,
    level,
    surfaces,
    ...(settingsWinner ? { settingsWinner } : {}),
  });
  for (const res of results) console.log(renderRunSummary(res));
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

/** One-line-per-tally summary of an applied run, plus any warnings. */
function renderRunSummary(res: RunResult): string {
  const out: string[] = [];
  const head = `${chalk.cyan(res.source)} ${chalk.dim("→")} ${chalk.cyan(
    res.target,
  )}`;
  const tally = [
    res.created ? chalk.green(`+${res.created} created`) : "",
    res.updated ? chalk.yellow(`~${res.updated} updated`) : "",
    res.deleted ? chalk.red(`-${res.deleted} deleted`) : "",
  ].filter(Boolean);
  out.push(
    `${head}  ${tally.length ? tally.join("  ") : chalk.gray("no changes")}`,
  );
  for (const w of res.warnings) out.push(chalk.yellow(`  ⚠ ${w}`));
  return out.join("\n");
}
