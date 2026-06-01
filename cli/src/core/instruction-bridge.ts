/**
 * Instruction bridge (CLAUDE.md <-> AGENTS.md)
 *
 * AGENTS.md is the canonical, single source of truth (the Linux Foundation /
 * Agentic AI Foundation standard, read natively by Codex, Cursor, Gemini, ...).
 * Claude Code does NOT read AGENTS.md (anthropics/claude-code#34235), so the
 * bridge makes Claude's CLAUDE.md reference the canonical file.
 *
 * Three strategies:
 *  - "import" (default): CLAUDE.md contains `@AGENTS.md` (Anthropic's recommended
 *    single-source approach — content lives only in AGENTS.md).
 *  - "symlink": CLAUDE.md is a symlink to AGENTS.md (one inode).
 *  - "copy": CLAUDE.md is a full copy of the content (drift-prone; for envs
 *    where imports/symlinks misbehave).
 *
 * The bridge is intentionally non-destructive: it never overwrites a CLAUDE.md
 * that holds independent, real content — it warns instead. Content reconciliation
 * is the caller's responsibility (the sync pipeline), keeping this engine pure.
 *
 * @since fork
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite } from "@src/utils/atomic-write.js";
import * as fileOps from "@src/utils/file-ops.js";

export type InstructionStrategy = "import" | "symlink" | "copy";

export const DEFAULT_CANONICAL_FILE = "AGENTS.md";
export const DEFAULT_CLAUDE_FILE = "CLAUDE.md";
export const DEFAULT_STRATEGY: InstructionStrategy = "import";

export interface BridgeOptions {
  /** Directory holding the instruction files (project root, or a tool dir). */
  dir: string;
  /** Canonical filename that holds the real content. Default "AGENTS.md". */
  canonicalFile?: string;
  /** Claude's instruction filename. Default "CLAUDE.md". */
  claudeFile?: string;
  /** How CLAUDE.md should reference the canonical file. Default "import". */
  strategy?: InstructionStrategy;
}

export interface ReadResult {
  /** Canonical content, or null when no usable instruction file exists. */
  content: string | null;
  /** Filename the content was read from, or null. */
  from: string | null;
}

export interface BridgeResult {
  /** Absolute path to the canonical (AGENTS.md) file. */
  canonicalPath: string;
  /** Absolute path to Claude's file (omitted by tools that don't use CLAUDE.md). */
  claudePath?: string;
  /** Files created/updated (absolute paths). */
  written: string[];
  /** Files left untouched because they were already correct (absolute paths). */
  unchanged: string[];
  /** Non-fatal warnings (e.g. refused to clobber independent content). */
  warnings: string[];
  /** Strategy actually applied. */
  strategy: InstructionStrategy;
}

interface ResolvedOptions {
  dir: string;
  canonicalFile: string;
  claudeFile: string;
  strategy: InstructionStrategy;
}

function resolve(opts: BridgeOptions): ResolvedOptions {
  return {
    dir: opts.dir,
    canonicalFile: opts.canonicalFile ?? DEFAULT_CANONICAL_FILE,
    claudeFile: opts.claudeFile ?? DEFAULT_CLAUDE_FILE,
    strategy: opts.strategy ?? DEFAULT_STRATEGY,
  };
}

/** The single line a bridged CLAUDE.md contains in "import" mode. */
export function importLine(canonicalFile: string): string {
  return `@${canonicalFile}`;
}

/**
 * True when `text` is nothing but an `@<canonicalFile>` import (optionally
 * `@./<canonicalFile>`), ignoring blank lines and HTML comments. Such a file
 * carries no independent content and is safe to (re)generate.
 */
export function isImportOnly(text: string, canonicalFile: string): boolean {
  const meaningful = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("<!--"));

  if (meaningful.length !== 1) return false;
  const line = meaningful[0]!;
  return line === `@${canonicalFile}` || line === `@./${canonicalFile}`;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Normalize to a single trailing newline for stable, idempotent writes. */
function withTrailingNewline(content: string): string {
  const trimmed = content.replace(/\s+$/, "");
  return trimmed.length > 0 ? `${trimmed}\n` : "";
}

/**
 * Read the canonical instruction content from a directory.
 *
 * Priority:
 *  1. AGENTS.md (the canonical file) if it exists.
 *  2. CLAUDE.md, IF it holds real content (migration case: a pre-existing
 *     CLAUDE.md whose content should become the new canonical AGENTS.md).
 *     An import-only CLAUDE.md whose target is missing yields no content.
 */
export async function readInstructionContent(
  opts: BridgeOptions,
): Promise<ReadResult> {
  const { dir, canonicalFile, claudeFile } = resolve(opts);

  const canonicalText = await readText(join(dir, canonicalFile));
  if (canonicalText !== null) {
    return { content: canonicalText, from: canonicalFile };
  }

  const claudeText = await readText(join(dir, claudeFile));
  if (claudeText !== null && !isImportOnly(claudeText, canonicalFile)) {
    return { content: claudeText, from: claudeFile };
  }

  return { content: null, from: null };
}

/**
 * Materialize the bridge: write the canonical content to AGENTS.md and make
 * CLAUDE.md reference it per `strategy`. Idempotent and non-destructive.
 */
export async function bridgeInstructions(
  content: string,
  opts: BridgeOptions,
): Promise<BridgeResult> {
  const { dir, canonicalFile, claudeFile, strategy } = resolve(opts);
  const canonicalPath = join(dir, canonicalFile);
  const claudePath = join(dir, claudeFile);

  const written: string[] = [];
  const unchanged: string[] = [];
  const warnings: string[] = [];

  await fileOps.ensureDir(dir);

  // 1. Canonical file: write the real content (idempotent).
  const desiredCanonical = withTrailingNewline(content);
  const existingCanonical = await readText(canonicalPath);
  if (existingCanonical !== desiredCanonical) {
    await atomicWrite(canonicalPath, desiredCanonical);
    written.push(canonicalPath);
  } else {
    unchanged.push(canonicalPath);
  }

  // 2. Claude's file: reference the canonical file per strategy.
  await bridgeClaudeFile({
    canonicalFile,
    canonicalPath,
    canonicalContent: desiredCanonical,
    claudePath,
    strategy,
    written,
    unchanged,
    warnings,
  });

  return { canonicalPath, claudePath, written, unchanged, warnings, strategy };
}

interface ClaudeBridgeInput {
  canonicalFile: string;
  canonicalPath: string;
  canonicalContent: string;
  claudePath: string;
  strategy: InstructionStrategy;
  written: string[];
  unchanged: string[];
  warnings: string[];
}

async function bridgeClaudeFile(input: ClaudeBridgeInput): Promise<void> {
  const {
    canonicalFile,
    canonicalPath,
    canonicalContent,
    claudePath,
    strategy,
    written,
    unchanged,
    warnings,
  } = input;

  const isLink = await fileOps.isSymlink(claudePath);
  const existing = isLink ? null : await readText(claudePath);

  // Guard: never silently destroy a CLAUDE.md that has its own real content.
  // "Real" = exists, not a symlink, not import-only, and differs from the
  // canonical content we're about to point at.
  const hasIndependentContent =
    existing !== null &&
    !isImportOnly(existing, canonicalFile) &&
    withTrailingNewline(existing) !== canonicalContent;

  if (hasIndependentContent) {
    warnings.push(
      `${claudePath} has independent content; left unchanged. ` +
        `Reconcile it into ${canonicalFile} first (or remove it) to enable the bridge.`,
    );
    unchanged.push(claudePath);
    return;
  }

  if (strategy === "symlink") {
    const target = await currentSymlinkTarget(claudePath, isLink);
    if (
      target === canonicalFile ||
      target === `./${canonicalFile}` ||
      target === canonicalPath
    ) {
      unchanged.push(claudePath);
      return;
    }
    // Replace whatever is there with a symlink to the canonical file.
    // createSymlink stats its source relative to cwd, so pass the absolute path.
    if (existing !== null || isLink) {
      await fileOps.remove(claudePath);
    }
    await fileOps.createSymlink(claudePath, canonicalPath);
    written.push(claudePath);
    return;
  }

  if (strategy === "copy") {
    if (existing !== canonicalContent) {
      await atomicWrite(claudePath, canonicalContent);
      written.push(claudePath);
    } else {
      unchanged.push(claudePath);
    }
    return;
  }

  // strategy === "import"
  const desired = `${importLine(canonicalFile)}\n`;
  if (isLink) {
    // An existing symlink isn't an import file; replace it.
    await fileOps.remove(claudePath);
    await atomicWrite(claudePath, desired);
    written.push(claudePath);
    return;
  }
  if (existing !== desired) {
    await atomicWrite(claudePath, desired);
    written.push(claudePath);
  } else {
    unchanged.push(claudePath);
  }
}

async function currentSymlinkTarget(
  path: string,
  isLink: boolean,
): Promise<string | null> {
  if (!isLink) return null;
  try {
    return await fileOps.resolveSymlink(path);
  } catch {
    return null;
  }
}

/**
 * High-level convenience: read the canonical content from `dir` and, if any
 * exists, materialize the bridge. Returns null when there is nothing to sync.
 */
export async function syncInstructionsInDir(
  opts: BridgeOptions,
): Promise<BridgeResult | null> {
  const { content } = await readInstructionContent(opts);
  if (content === null) return null;
  return bridgeInstructions(content, opts);
}
