/**
 * Dogfood the UI's NON-interactive pieces against a COPY of the real config:
 * render the status board + the visual preview (no prompts needed). Never
 * touches the real ~/.claude or ~/.codex, and copies only small files.
 * Run from cli/:  node_modules/.bin/tsx scripts/dogfood-ui.mts
 */
import { cp, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { selectableSurfaces } from "@src/ui/menu.js";
import { buildPreview, renderPreview } from "@src/ui/preview.js";
import { renderBoard } from "@src/ui/run.js";
import { computeSurfaceStatus } from "@src/ui/surface-status.js";

const HOME = homedir();
const SB = join(process.cwd(), "..", "dogfood-sandbox");

async function cpSafe(from: string, to: string) {
  try {
    await cp(from, to, { recursive: true });
  } catch {
    /* missing — ignore */
  }
}

await rm(SB, { recursive: true, force: true });
await mkdir(join(SB, ".claude"), { recursive: true });
await mkdir(join(SB, ".codex"), { recursive: true });
await cpSafe(
  join(HOME, ".claude/settings.json"),
  join(SB, ".claude/settings.json"),
);
await cpSafe(
  join(HOME, ".claude/settings.local.json"),
  join(SB, ".claude/settings.local.json"),
);
await cpSafe(join(HOME, ".claude/skills"), join(SB, ".claude/skills"));
await cpSafe(join(HOME, ".codex/config.toml"), join(SB, ".codex/config.toml"));
await cpSafe(join(HOME, ".codex/skills"), join(SB, ".codex/skills"));

// Direction: Codex → Claude (Codex has the MCP servers + Linear approvals).
const params = {
  sourceTool: "codex" as const,
  targetTool: "claude-code" as const,
  projectDir: SB,
  level: "user" as const,
};

const board = await computeSurfaceStatus(params);
console.log("\n=== STATUS BOARD ===\n");
console.log(renderBoard(board, "user"));

const surfaces = selectableSurfaces(board).map((s) => s.key);
const previews = await buildPreview({ ...params, surfaces });
console.log("\n=== VISUAL PREVIEW (all supported surfaces) ===\n");
console.log(renderPreview(previews));
console.log("");
