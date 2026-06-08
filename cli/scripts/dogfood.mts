/**
 * Dogfood: run the instruction + settings engines against a COPY of the real
 * ~/.claude and ~/.codex config (small files only — never the real dirs, never
 * the secrets). Demonstrates concrete output. Run from the cli/ dir:
 *   node_modules/.bin/tsx scripts/dogfood.mts
 */
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { syncExtraSurfaces } from "@src/core/extra-surfaces.js";

const HOME = homedir();
const SANDBOX = join(process.cwd(), "..", "dogfood-sandbox");

const hr = (s: string) =>
  console.log(`\n${"━".repeat(72)}\n${s}\n${"━".repeat(72)}`);

async function cp(from: string, to: string) {
  try {
    await copyFile(from, to);
    return true;
  } catch {
    return false;
  }
}

async function show(path: string, label: string) {
  try {
    console.log(`\n--- ${label} (${path.replace(SANDBOX, "<sandbox>")}) ---`);
    console.log(await readFile(path, "utf-8"));
  } catch {
    console.log(`\n--- ${label}: (absent) ---`);
  }
}

/** Print only the settings-relevant lines of a TOML file (no urls/secrets). */
async function showCodexManagedKeys(path: string, label: string) {
  const text = await readFile(path, "utf-8").catch(() => "");
  const keep = text
    .split("\n")
    .filter((l) =>
      /^(approval_policy|sandbox_mode|\[tools\]|web_search|\[mcp_servers\.[^.]+\.tools|approval_mode|model|personality)/.test(
        l.trim(),
      ),
    );
  console.log(`\n--- ${label}: managed/settings keys in config.toml ---`);
  console.log(keep.length ? keep.join("\n") : "(none)");
}

async function freshSandbox() {
  await rm(SANDBOX, { recursive: true, force: true });
  await mkdir(join(SANDBOX, ".claude"), { recursive: true });
  await mkdir(join(SANDBOX, ".codex"), { recursive: true });
  const c1 = await cp(
    join(HOME, ".claude/settings.json"),
    join(SANDBOX, ".claude/settings.json"),
  );
  const c2 = await cp(
    join(HOME, ".claude/settings.local.json"),
    join(SANDBOX, ".claude/settings.local.json"),
  );
  const c3 = await cp(
    join(HOME, ".codex/config.toml"),
    join(SANDBOX, ".codex/config.toml"),
  );
  console.log(
    `seeded sandbox: settings.json=${c1} settings.local.json=${c2} config.toml=${c3}`,
  );
}

const userRun = (
  sourceTool: "codex" | "claude-code",
  target: "codex" | "claude-code",
  sync: Record<string, boolean>,
) =>
  syncExtraSurfaces({
    sourceTool,
    targetTools: [target],
    projectDir: SANDBOX,
    level: "user",
    syncConfig: { skills: false, mcp: false, ...sync },
  });

// ─── Demo A: settings Codex → Claude (your real Linear per-tool approvals) ───
hr("DEMO A — settings: Codex → Claude Code");
await freshSandbox();
const a = await userRun("codex", "claude-code", { settings: true });
console.log("\noutcomes:", JSON.stringify(a, null, 2));
await show(
  join(SANDBOX, ".claude/settings.json"),
  "generated Claude settings.json",
);

// ─── Demo B: settings Claude → Codex (your real 28-entry allowlist) ──────────
hr("DEMO B — settings: Claude Code → Codex");
await freshSandbox();
await showCodexManagedKeys(join(SANDBOX, ".codex/config.toml"), "BEFORE");
const b = await userRun("claude-code", "codex", { settings: true });
console.log("\noutcomes:", JSON.stringify(b, null, 2));
await showCodexManagedKeys(join(SANDBOX, ".codex/config.toml"), "AFTER");

// ─── Demo C: instructions Codex → Claude (real state, then seeded) ───────────
hr("DEMO C — instructions: Codex → Claude Code");
await freshSandbox();
const c0 = await userRun("codex", "claude-code", { instructions: true });
console.log(
  "\nreal state (no instruction files):",
  JSON.stringify(c0, null, 2),
);

await writeFile(
  join(SANDBOX, ".codex/AGENTS.md"),
  "# Global agent rules\n\n- Prefer TypeScript.\n- Keep changes small.\n",
);
const c1 = await userRun("codex", "claude-code", { instructions: true });
console.log("\nafter seeding ~/.codex/AGENTS.md:", JSON.stringify(c1, null, 2));
await show(join(SANDBOX, ".claude/AGENTS.md"), "generated ~/.claude/AGENTS.md");
await show(join(SANDBOX, ".claude/CLAUDE.md"), "generated ~/.claude/CLAUDE.md");

hr("done — sandbox left at dogfood-sandbox/ for inspection");
