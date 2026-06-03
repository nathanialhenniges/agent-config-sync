/**
 * Shared terminal "UI kit": one place for glyphs, status badges, cards, rules,
 * and width-aware padding/truncation so the dashboard looks consistent and
 * stays monochrome-safe (every status pairs a glyph + a word, not just color).
 *
 * @since fork
 */

import { homedir } from "node:os";
import boxen from "boxen";
import chalk from "chalk";
import figures from "figures";

/** Cross-platform glyphs (figures falls back gracefully on Windows). */
export const glyph = {
  ok: figures.tick, // ✓
  diff: figures.cross, // ✗
  empty: figures.bullet, // ●
  na: "—",
  dotFilled: "●",
  dotOpen: "○",
  arrow: figures.arrowRight, // →
  pointer: figures.pointer, // ❯
  branch: "└─",
};

export type BadgeKind = "synced" | "differs" | "empty" | "na";

/** A leading dot (color/fill = a second, non-color signal) + a worded flag. */
export function badge(kind: BadgeKind): { dot: string; flag: string } {
  switch (kind) {
    case "differs":
      return {
        dot: chalk.yellow(glyph.dotFilled),
        flag: chalk.yellow(`${glyph.diff} differs`),
      };
    case "synced":
      return {
        dot: chalk.green(glyph.dotOpen),
        flag: chalk.green(`${glyph.ok} synced`),
      };
    case "empty":
      return {
        dot: chalk.dim(glyph.dotOpen),
        flag: chalk.dim(`${glyph.empty} empty`),
      };
    default:
      return { dot: chalk.dim("·"), flag: chalk.dim(`${glyph.na} n/a`) };
  }
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Visible width of a string, ignoring ANSI color codes. */
export function visibleWidth(s: string): number {
  return s.replace(ANSI_RE, "").length;
}

/** Right-pad to a visible width (ANSI-aware). */
export function pad(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - visibleWidth(s)));
}

/** A dim horizontal rule. */
export function rule(width: number): string {
  return chalk.dim("─".repeat(Math.max(0, width)));
}

/** Replace the home-dir prefix of a path with `~`. */
export function abbrevHome(p: string): string {
  const home = homedir();
  if (p === home) return "~";
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/** Truncate a list to `max` names, returning the rest count. */
export function truncateList(
  names: string[],
  max: number,
): { shown: string[]; more: number } {
  if (names.length <= max) return { shown: names, more: 0 };
  return { shown: names.slice(0, max), more: names.length - max };
}

/** A rounded, titled card (header / secondary panels). */
export function card(
  body: string,
  opts?: { title?: string; borderColor?: string; dim?: boolean },
): string {
  return boxen(body, {
    padding: { top: 0, bottom: 0, left: 1, right: 1 },
    borderStyle: "round",
    borderColor: opts?.borderColor ?? (opts?.dim ? "gray" : "cyan"),
    ...(opts?.title ? { title: opts.title } : {}),
    titleAlignment: "left",
  });
}
