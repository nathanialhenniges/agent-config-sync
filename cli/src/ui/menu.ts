/**
 * Interactive menu prompts (inquirer) + the pure selection helpers behind them.
 * The pure helpers are unit-tested; the prompt wrappers are thin.
 *
 * @since fork
 */

import chalk from "chalk";
import inquirer from "inquirer";
import type { ToolName } from "@src/types/config.js";
import type {
  StatusBoard,
  SurfaceKey,
  SurfaceStatus,
} from "./surface-status.js";

export interface Direction {
  source: ToolName;
  target: ToolName;
}

/** What the top-level action menu can return. */
export type Action =
  | { kind: "update"; source: ToolName; target: ToolName }
  | { kind: "converge" }
  | { kind: "quit" };

/** All ordered source→target pairs from the detected tools. */
export function directionChoices(
  tools: ToolName[],
): { name: string; value: Direction }[] {
  const out: { name: string; value: Direction }[] = [];
  for (const source of tools) {
    for (const target of tools) {
      if (source === target) continue;
      out.push({ name: `${source}  →  ${target}`, value: { source, target } });
    }
  }
  return out;
}

/** Surfaces a user can choose to sync (everything the target actually supports). */
export function selectableSurfaces(board: StatusBoard): SurfaceStatus[] {
  return board.surfaces.filter((s) => s.state !== "unsupported");
}

/** Surfaces pre-checked by default: the ones that currently differ. */
export function defaultSelection(board: StatusBoard): SurfaceKey[] {
  return board.surfaces.filter((s) => s.state === "differs").map((s) => s.key);
}

function statusHint(s: SurfaceStatus): string {
  switch (s.state) {
    case "differs":
      return chalk.yellow(
        `  — ${s.diffCount} change${s.diffCount === 1 ? "" : "s"}`,
      );
    case "in-sync":
      return chalk.gray("  — in sync");
    case "empty":
      return chalk.gray("  — nothing yet");
    default:
      return "";
  }
}

export async function pickDirection(tools: ToolName[]): Promise<Direction> {
  const choices = directionChoices(tools);
  if (choices.length === 1) return choices[0]!.value;
  const { dir } = await inquirer.prompt<{ dir: Direction }>([
    {
      type: "select",
      name: "dir",
      message: "Sync direction (source → target)?",
      choices,
    },
  ]);
  return dir;
}

export async function pickSurfaces(board: StatusBoard): Promise<SurfaceKey[]> {
  const selectable = selectableSurfaces(board);
  const def = new Set(defaultSelection(board));
  const choices = selectable.map((s) => ({
    name: `${s.label}${statusHint(s)}`,
    value: s.key,
    checked: def.has(s.key),
  }));
  const { surfaces } = await inquirer.prompt<{ surfaces: SurfaceKey[] }>([
    {
      type: "checkbox",
      name: "surfaces",
      message: "What do you want to sync? (space to toggle, enter to confirm)",
      choices,
    },
  ]);
  return surfaces;
}

export async function confirmApply(): Promise<boolean> {
  const { ok } = await inquirer.prompt<{ ok: boolean }>([
    {
      type: "confirm",
      name: "ok",
      message: "Apply these changes?",
      default: true,
    },
  ]);
  return ok;
}

/**
 * Top-level action menu: one "bring <target> up to date (from <source>)" option
 * per ordered pair, plus converge-everything and quit.
 */
export async function actionMenu(tools: ToolName[]): Promise<Action> {
  const choices: { name: string; value: Action }[] = [];
  for (const target of tools) {
    for (const source of tools) {
      if (source === target) continue;
      choices.push({
        name: `Bring ${chalk.cyan(target)} up to date  ${chalk.gray(
          `(from ${source})`,
        )}`,
        value: { kind: "update", source, target },
      });
    }
  }
  choices.push({
    name: "Converge everything (bring all tools to the same level)",
    value: { kind: "converge" },
  });
  choices.push({ name: chalk.gray("Quit"), value: { kind: "quit" } });

  const { action } = await inquirer.prompt<{ action: Action }>([
    {
      type: "select",
      name: "action",
      message: "What would you like to do?",
      choices,
    },
  ]);
  return action;
}

/** Item-level checkbox for a single collection surface; all pre-checked. */
export async function pickItems(
  label: string,
  names: string[],
): Promise<string[]> {
  if (names.length === 0) return [];
  const { items } = await inquirer.prompt<{ items: string[] }>([
    {
      type: "checkbox",
      name: "items",
      message: `${label}: which items? (space to toggle, enter to confirm)`,
      choices: names.map((n) => ({ name: n, value: n, checked: true })),
    },
  ]);
  return items;
}

/** Pick which tool's settings/instructions win when converging. */
export async function pickWinner(tools: ToolName[]): Promise<ToolName> {
  const { winner } = await inquirer.prompt<{ winner: ToolName }>([
    {
      type: "select",
      name: "winner",
      message: "Which tool's settings/instructions should win?",
      choices: tools.map((t) => ({ name: t, value: t })),
    },
  ]);
  return winner;
}
