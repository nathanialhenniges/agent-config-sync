/**
 * Visual preview of a prospective sync (and, reused, the after-action summary).
 *
 * Organized around the user-facing surfaces. Collections (Skills/MCP/Commands/
 * Subagents) render as item lists (＋added ～changed －removed); the file-shaped
 * surfaces render real content/field diffs:
 *  - Instructions: a colored line diff (current target file vs the source's
 *    canonical content) via the `diff` package.
 *  - Settings: human-readable field changes (capability posture, web search,
 *    per-MCP-tool approvals) plus the lossy-conversion warnings.
 *
 * Pure read + pure engines (no writes), so it's safe to run for a preview.
 *
 * @since fork
 */

import chalk from "chalk";
import { diffLines } from "diff";
import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import { calculateDiff } from "@src/core/diff.js";
import {
  normalizedToClaude,
  normalizedToCodex,
  type NormalizedSettings,
} from "@src/core/settings-mapper.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import type { ItemType, Manifest } from "@src/types/manifest.js";
import {
  SURFACE_LABELS,
  SURFACE_ORDER,
  type SurfaceKey,
} from "./surface-status.js";

export type LineKind =
  | "add"
  | "remove"
  | "change"
  | "context"
  | "info"
  | "warn";

export interface PreviewLine {
  kind: LineKind;
  text: string;
}

export interface SurfacePreview {
  key: SurfaceKey;
  label: string;
  /** True when nothing would change for this surface. */
  empty: boolean;
  lines: PreviewLine[];
}

const ITEM_TYPE_TO_SURFACE: Record<ItemType, SurfaceKey> = {
  skill: "skills",
  mcp: "mcp",
  agent: "agents",
  command: "commands",
};
const COLLECTION_KEYS: SurfaceKey[] = ["skills", "mcp", "agents", "commands"];

const EMPTY_MANIFEST: Manifest = {
  version: "1.0.0",
  last_synced: "",
  items: {},
};

// ── Runtime capability narrowing ─────────────────────────────────────────────

interface InstructionReader {
  readInstructions(): Promise<string | null>;
}
interface SettingsReader {
  readNormalizedSettings(): Promise<{
    settings: NormalizedSettings;
    report: { warnings: string[] };
  }>;
}
function asInstructionReader(a: ToolAdapter): InstructionReader | null {
  return typeof (a as Partial<InstructionReader>).readInstructions ===
    "function"
    ? (a as unknown as InstructionReader)
    : null;
}
function asSettingsReader(a: ToolAdapter): SettingsReader | null {
  return typeof (a as Partial<SettingsReader>).readNormalizedSettings ===
    "function"
    ? (a as unknown as SettingsReader)
    : null;
}

// ── Diff renderer ────────────────────────────────────────────────────────────

/** Line-level diff of two texts; unchanged runs are collapsed to a count. */
export function renderDiff(before: string, after: string): PreviewLine[] {
  const out: PreviewLine[] = [];
  for (const part of diffLines(before ?? "", after ?? "")) {
    const lines = part.value.split("\n");
    if (lines[lines.length - 1] === "") lines.pop(); // trailing newline artifact
    if (part.added) {
      lines.forEach((t) => out.push({ kind: "add", text: t }));
    } else if (part.removed) {
      lines.forEach((t) => out.push({ kind: "remove", text: t }));
    } else if (lines.length > 0) {
      out.push({
        kind: "context",
        text: `… ${lines.length} unchanged line${lines.length === 1 ? "" : "s"}`,
      });
    }
  }
  return out;
}

// ── Builder ──────────────────────────────────────────────────────────────────

export async function buildPreview(params: {
  sourceTool: ToolName;
  targetTool: ToolName;
  projectDir: string;
  level: ConfigLevel;
  surfaces: SurfaceKey[];
}): Promise<SurfacePreview[]> {
  const { sourceTool, targetTool, projectDir, level, surfaces } = params;
  const source = getAdapter({ tool: sourceTool, baseDir: projectDir, level });
  const target = getAdapter({ tool: targetTool, baseDir: projectDir, level });
  const selected = new Set(surfaces);
  const previews = new Map<SurfaceKey, SurfacePreview>();

  // --- collections (one diff covers all four) ---
  if (COLLECTION_KEYS.some((k) => selected.has(k))) {
    const cap = target.getCapabilities();
    const [sSkills, sMcp, sAgents, sCmd] = await Promise.all([
      source.readSkills(),
      source.readMCPServers(),
      source.readAgents(),
      source.readCommands(),
    ]);
    const [tSkills, tMcp, tAgents, tCmd] = await Promise.all([
      cap.skills ? target.readSkills() : Promise.resolve([]),
      cap.mcp ? target.readMCPServers() : Promise.resolve([]),
      cap.agents ? target.readAgents() : Promise.resolve([]),
      cap.commands ? target.readCommands() : Promise.resolve([]),
    ]);
    const diff = calculateDiff({
      sourceSkills: sSkills,
      targetSkills: tSkills,
      sourceMCPServers: sMcp,
      targetMCPServers: tMcp,
      sourceAgents: sAgents,
      targetAgents: tAgents,
      sourceCommands: sCmd,
      targetCommands: tCmd,
      manifest: EMPTY_MANIFEST,
      mode: "safe",
      targetTool,
      targetCapabilities: {
        skills: cap.skills,
        mcp: cap.mcp,
        agents: cap.agents,
        commands: cap.commands,
      },
    });

    const byKey = new Map<SurfaceKey, PreviewLine[]>();
    const push = (op: { itemType: ItemType; name: string }, kind: LineKind) => {
      const key = ITEM_TYPE_TO_SURFACE[op.itemType];
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)!.push({ kind, text: op.name });
    };
    diff.toCreate.forEach((o) => push(o, "add"));
    diff.toUpdate.forEach((o) => push(o, "change"));
    diff.toDelete.forEach((o) => push(o, "remove"));

    for (const key of COLLECTION_KEYS) {
      if (!selected.has(key)) continue;
      const lines = byKey.get(key) ?? [];
      previews.set(key, {
        key,
        label: SURFACE_LABELS[key],
        empty: lines.length === 0,
        lines,
      });
    }
  }

  // --- instructions ---
  if (selected.has("instructions")) {
    previews.set("instructions", await instructionPreview(source, target));
  }

  // --- settings ---
  if (selected.has("settings")) {
    previews.set("settings", await settingsPreview(source, target, targetTool));
  }

  return SURFACE_ORDER.filter((k) => previews.has(k)).map(
    (k) => previews.get(k)!,
  );
}

async function instructionPreview(
  source: ToolAdapter,
  target: ToolAdapter,
): Promise<SurfacePreview> {
  const base = {
    key: "instructions" as const,
    label: SURFACE_LABELS.instructions,
  };
  const si = asInstructionReader(source);
  const ti = asInstructionReader(target);
  if (!si || !ti) return { ...base, empty: true, lines: [] };

  const after = (await si.readInstructions()) ?? "";
  const before = (await ti.readInstructions()) ?? "";
  if (after.trim() === before.trim())
    return { ...base, empty: true, lines: [] };
  return { ...base, empty: false, lines: renderDiff(before, after) };
}

function diffSettings(
  current: NormalizedSettings,
  desired: NormalizedSettings,
): PreviewLine[] {
  const lines: PreviewLine[] = [];
  if (current.posture !== desired.posture) {
    lines.push({
      kind: "change",
      text: `capability: ${current.posture} → ${desired.posture}`,
    });
  }
  const cw = current.webSearch ?? false;
  const dw = desired.webSearch ?? false;
  if (cw !== dw) {
    lines.push({
      kind: "change",
      text: `web search: ${cw ? "on" : "off"} → ${dw ? "on" : "off"}`,
    });
  }
  const cur = current.mcpToolApproval ?? {};
  const des = desired.mcpToolApproval ?? {};
  for (const k of [
    ...new Set([...Object.keys(cur), ...Object.keys(des)]),
  ].sort()) {
    const a = cur[k];
    const b = des[k];
    if (a === b) continue;
    if (!a) lines.push({ kind: "add", text: `gate ${k}: ${b}` });
    else if (!b) lines.push({ kind: "remove", text: `ungate ${k}` });
    else lines.push({ kind: "change", text: `${k}: ${a} → ${b}` });
  }
  return lines;
}

async function settingsPreview(
  source: ToolAdapter,
  target: ToolAdapter,
  targetTool: ToolName,
): Promise<SurfacePreview> {
  const base = { key: "settings" as const, label: SURFACE_LABELS.settings };
  const ss = asSettingsReader(source);
  const ts = asSettingsReader(target);
  if (!ss || !ts) return { ...base, empty: true, lines: [] };

  const src = await ss.readNormalizedSettings();
  const tgt = await ts.readNormalizedSettings();
  const lines = diffSettings(tgt.settings, src.settings); // current -> desired

  if (lines.length === 0) return { ...base, empty: true, lines: [] };

  // lossy-conversion warnings for this direction
  const mapReport =
    targetTool === "codex"
      ? normalizedToCodex(src.settings).report
      : normalizedToClaude(src.settings).report;
  for (const w of [...src.report.warnings, ...mapReport.warnings]) {
    lines.push({ kind: "warn", text: w });
  }
  return { ...base, empty: false, lines };
}

// ── Terminal rendering ───────────────────────────────────────────────────────

function colorLine(l: PreviewLine): string {
  switch (l.kind) {
    case "add":
      return chalk.green(`  + ${l.text}`);
    case "remove":
      return chalk.red(`  - ${l.text}`);
    case "change":
      return chalk.yellow(`  ~ ${l.text}`);
    case "warn":
      return chalk.yellow(`  ⚠ ${l.text}`);
    case "info":
      return chalk.cyan(`  ${l.text}`);
    default:
      return chalk.dim(`    ${l.text}`);
  }
}

/** Render previews to a terminal string. `applied` flips the in-sync wording. */
export function renderPreview(
  previews: SurfacePreview[],
  applied = false,
): string {
  const out: string[] = [];
  for (const p of previews) {
    if (p.empty) {
      out.push(`${chalk.bold(p.label)} ${chalk.gray("✓ in sync")}`);
      continue;
    }
    out.push(chalk.bold(p.label) + (applied ? chalk.gray("  (applied)") : ""));
    for (const l of p.lines) out.push(colorLine(l));
  }
  return out.join("\n");
}
