/**
 * Monorepo module sync.
 *
 * When a project sets `modules` (globs), the instruction file is replicated into
 * each matched module directory so every package in a monorepo gets the AI
 * instructions. Reuses the per-tool instruction writers via per-module adapters.
 *
 * Glob support is intentionally minimal (no dependency): a literal directory, or
 * a trailing `/*` matching immediate subdirectories (e.g. "packages/*").
 *
 * @since fork
 */

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ToolAdapter } from "@src/adapters/base.js";
import { getAdapter } from "@src/adapters/registry.js";
import type { SurfaceOutcome } from "@src/core/extra-surfaces.js";
import type {
  BridgeResult,
  InstructionStrategy,
} from "@src/core/instruction-bridge.js";
import type { ConfigLevel, ToolName } from "@src/types/config.js";
import * as fileOps from "@src/utils/file-ops.js";

interface InstructionCapable {
  readInstructions(): Promise<string | null>;
  writeInstructions(
    content: string,
    strategy?: InstructionStrategy,
  ): Promise<BridgeResult>;
}

function asInstructionCapable(
  a: ToolAdapter,
): (ToolAdapter & InstructionCapable) | null {
  const c = a as Partial<InstructionCapable>;
  return typeof c.readInstructions === "function" &&
    typeof c.writeInstructions === "function"
    ? (a as ToolAdapter & InstructionCapable)
    : null;
}

/**
 * Resolve module globs (relative to projectDir) to absolute directories.
 * Supports a trailing `/*` (immediate subdirs) and literal directories.
 */
export async function resolveModuleDirs(
  projectDir: string,
  globs: string[],
): Promise<string[]> {
  const dirs = new Set<string>();
  for (const glob of globs) {
    if (glob.endsWith("/*")) {
      const base = join(projectDir, glob.slice(0, -2));
      try {
        const entries = await readdir(base, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith(".")) {
            dirs.add(join(base, entry.name));
          }
        }
      } catch {
        // base dir doesn't exist — skip
      }
    } else {
      const dir = join(projectDir, glob);
      if (await fileOps.pathExists(dir)) dirs.add(dir);
    }
  }
  return [...dirs].sort();
}

export interface ModuleSyncParams {
  sourceTool: ToolName;
  targetTools: ToolName[];
  projectDir: string;
  level: ConfigLevel;
  modules: string[];
  strategy?: InstructionStrategy;
  dryRun?: boolean;
}

/**
 * Replicate the source instruction content into each matched module directory,
 * once per instruction-capable tool. Returns a SurfaceOutcome per (module,tool).
 */
export async function syncModuleInstructions(
  params: ModuleSyncParams,
): Promise<SurfaceOutcome[]> {
  const { sourceTool, targetTools, projectDir, level, modules, strategy } =
    params;
  const out: SurfaceOutcome[] = [];

  // Read the canonical instruction content once, from the project root.
  const src = asInstructionCapable(
    getAdapter({ tool: sourceTool, baseDir: projectDir, level }),
  );
  const content = src ? await src.readInstructions() : null;
  if (!content || content.trim().length === 0) return out;

  const moduleDirs = await resolveModuleDirs(projectDir, modules);
  const tools = Array.from(new Set<ToolName>([sourceTool, ...targetTools]));

  for (const moduleDir of moduleDirs) {
    for (const tool of tools) {
      const adapter = getAdapter({
        tool,
        baseDir: moduleDir,
        level: "project",
      });
      const capable = asInstructionCapable(adapter);
      if (!capable || !adapter.getCapabilities().instructions) continue;

      if (params.dryRun) {
        out.push({
          surface: "instructions",
          tool,
          written: (adapter.getInstructionPaths?.() ?? []).map((p) =>
            join(moduleDir, p),
          ),
          unchanged: [],
          warnings: [],
        });
        continue;
      }

      const result = await capable.writeInstructions(content, strategy);
      out.push({
        surface: "instructions",
        tool,
        written: result.written,
        unchanged: result.unchanged,
        warnings: result.warnings,
      });
    }
  }
  return out;
}
