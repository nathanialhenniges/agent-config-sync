/**
 * Interactive menu prompts (@clack/prompts) + the pure selection helpers behind
 * them. The pure helpers are unit-tested; the prompt wrappers are thin shells
 * that map our data onto clack's select/multiselect/confirm and exit cleanly on
 * cancel (Ctrl-C / Esc).
 *
 * @since fork
 */

import { cancel, confirm, isCancel, multiselect, select } from "@clack/prompts";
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

/** A short hint string for a surface (shown dimmed beside its label). */
export function statusHint(s: SurfaceStatus): string {
  switch (s.state) {
    case "differs":
      return `${s.diffCount} change${s.diffCount === 1 ? "" : "s"}`;
    case "in-sync":
      return "in sync";
    case "empty":
      return "nothing yet";
    default:
      return "";
  }
}

/** Exit gracefully when a clack prompt is cancelled (Ctrl-C / Esc). */
function bail<T>(value: T | symbol): T {
  if (isCancel(value)) {
    cancel("Cancelled — nothing was written.");
    process.exit(0);
  }
  return value as T;
}

export async function pickDirection(tools: ToolName[]): Promise<Direction> {
  const choices = directionChoices(tools);
  if (choices.length === 1) return choices[0]!.value;
  return bail(
    await select<Direction>({
      message: "Sync direction (source → target)?",
      options: choices.map((c) => ({ value: c.value, label: c.name })),
    }),
  );
}

export async function pickSurfaces(board: StatusBoard): Promise<SurfaceKey[]> {
  const selectable = selectableSurfaces(board);
  if (selectable.length === 0) return [];
  return bail(
    await multiselect<SurfaceKey>({
      message: "What to sync? (space toggles, enter confirms)",
      options: selectable.map((s) => ({
        value: s.key,
        label: s.label,
        hint: statusHint(s),
      })),
      initialValues: defaultSelection(board),
      required: false,
    }),
  );
}

export async function confirmApply(): Promise<boolean> {
  return bail(
    await confirm({ message: "Apply these changes?", initialValue: true }),
  );
}

/**
 * Top-level action menu: one "bring <target> up to date (from <source>)" option
 * per ordered pair, plus converge-everything and quit.
 */
export function buildActionOptions(
  tools: ToolName[],
): { value: string; label: string; hint?: string }[] {
  const options: { value: string; label: string; hint?: string }[] = [];
  for (const target of tools) {
    for (const source of tools) {
      if (source === target) continue;
      options.push({
        value: `update:${source}:${target}`,
        label: `${source} -> ${target}`,
        hint: `bring ${target} up to date from ${source}`,
      });
    }
  }
  options.push({
    value: "converge",
    label: "Converge everything",
    hint: "bring all tools to the same level",
  });
  options.push({ value: "quit", label: "Quit" });
  return options;
}

export async function actionMenu(tools: ToolName[]): Promise<Action> {
  const options = buildActionOptions(tools);
  const key = bail(
    await select<string>({ message: "What would you like to do?", options }),
  );
  if (key === "converge") return { kind: "converge" };
  if (key.startsWith("update:")) {
    const [, source, target] = key.split(":") as [string, ToolName, ToolName];
    return { kind: "update", source, target };
  }
  return { kind: "quit" };
}

/** Item-level multiselect for a single collection surface; all pre-checked. */
export async function pickItems(
  label: string,
  names: string[],
): Promise<string[]> {
  if (names.length === 0) return [];
  return bail(
    await multiselect<string>({
      message: `${label}: which items?`,
      options: names.map((n) => ({ value: n, label: n })),
      initialValues: names,
      required: false,
    }),
  );
}

/** Pick which tool's settings/instructions win when converging. */
export async function pickWinner(tools: ToolName[]): Promise<ToolName> {
  return bail(
    await select<ToolName>({
      message: "Which tool's settings/instructions should win?",
      options: tools.map((t) => ({ value: t, label: t })),
    }),
  );
}
