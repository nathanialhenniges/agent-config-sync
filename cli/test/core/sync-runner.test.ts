/**
 * Tests for the composable sync runner (applyDirectional + converge).
 *
 * These exercise the real engines through mock-fs: a project-level
 * claude-code <-> codex setup with .claude/.codex dirs, a root .mcp.json,
 * and codex's config.toml.
 */

import { readFile, readdir } from "node:fs/promises";
import mockFs from "mock-fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  instructionBaseKey,
  type SurfaceOutcome,
} from "@src/core/extra-surfaces.js";
import { saveManifest } from "@src/core/manifest-manager.js";
import { applyDirectional, converge } from "@src/core/sync-runner.js";
import { hashInstruction } from "@src/utils/hash.js";

// Mock the home dir into the mock-fs tree so loadManifest/saveManifest resolve
// to a path mock-fs serves (the manifest cache lives under ~/.acs/cache/...).
const TEST_HOME = "/home/test";
vi.mock("node:os", () => ({
  homedir: () => "/home/test",
  tmpdir: () => "/tmp",
}));

const dir = "/proj";

/** A minimal SKILL.md body (gray-matter frontmatter + content). */
function skillFile(description: string): string {
  return `---\ndescription: ${description}\n---\n\nDo the thing.\n`;
}

/** List skill names (sub-directories) under a tool's skills dir. */
async function listSkills(configDir: string): Promise<string[]> {
  const entries = await readdir(`${dir}/${configDir}/skills`, {
    withFileTypes: true,
  });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

describe("sync-runner", () => {
  afterEach(() => mockFs.restore());

  describe("applyDirectional", () => {
    it("creates skills + mcp into an empty codex target", async () => {
      mockFs({
        [dir]: {
          ".claude": {
            skills: {
              alpha: { "SKILL.md": skillFile("Alpha skill") },
              beta: { "SKILL.md": skillFile("Beta skill") },
            },
          },
          ".mcp.json": JSON.stringify({
            mcpServers: {
              fs: { command: "fs-server", args: ["--root", "."] },
              git: { command: "git-server" },
            },
          }),
          ".codex": {},
        },
      });

      const result = await applyDirectional({
        source: "claude-code",
        target: "codex",
        projectDir: dir,
        level: "project",
        surfaces: ["skills", "mcp"],
      });

      expect(result.source).toBe("claude-code");
      expect(result.target).toBe("codex");
      // 2 skills + 2 mcp servers freshly created into the empty target.
      expect(result.created).toBe(4);
      expect(result.updated).toBe(0);
      expect(result.deleted).toBe(0);

      // Skills materialized as directories under .codex/skills/.
      expect(await listSkills(".codex")).toEqual(["alpha", "beta"]);

      // MCP servers written to codex's config.toml.
      const toml = await readFile(`${dir}/.codex/config.toml`, "utf-8");
      expect(toml).toContain("[mcp_servers.fs]");
      expect(toml).toContain("[mcp_servers.git]");
    });

    it("honors a selection filter and syncs only the named mcp server", async () => {
      mockFs({
        [dir]: {
          ".claude": {
            skills: {},
          },
          ".mcp.json": JSON.stringify({
            mcpServers: {
              fs: { command: "fs-server" },
              git: { command: "git-server" },
            },
          }),
          ".codex": {},
        },
      });

      const result = await applyDirectional({
        source: "claude-code",
        target: "codex",
        projectDir: dir,
        level: "project",
        surfaces: ["mcp"],
        selection: { mcp: ["git"] },
      });

      // Only the one selected server is created.
      expect(result.created).toBe(1);

      const toml = await readFile(`${dir}/.codex/config.toml`, "utf-8");
      expect(toml).toContain("[mcp_servers.git]");
      expect(toml).not.toContain("[mcp_servers.fs]");
    });
  });

  describe("instructions conflict gating", () => {
    const COPILOT_FILE = `${dir}/.github/copilot-instructions.md`;

    /** Seed the manifest BASE for the copilot instruction surface. */
    async function seedBase(content: string): Promise<void> {
      await saveManifest(
        {
          version: "1.0.0",
          last_synced: "2026-01-01T00:00:00.000Z",
          items: {
            [instructionBaseKey("github-copilot")]: {
              type: "skill",
              name: instructionBaseKey("github-copilot"),
              hash: hashInstruction(content),
              last_synced: "2026-01-01T00:00:00.000Z",
              targets: {},
            },
          },
        },
        dir,
      );
    }

    function copilotOutcome(
      outcomes: SurfaceOutcome[],
    ): SurfaceOutcome | undefined {
      return outcomes.find(
        (o) => o.surface === "instructions" && o.tool === "github-copilot",
      );
    }

    it("applyDirectional refuses to clobber a diverged copilot target", async () => {
      mockFs({
        [TEST_HOME]: {},
        [dir]: {
          "CLAUDE.md": "new shared rules\n",
          ".github": { "copilot-instructions.md": "locally tweaked\n" },
        },
      });
      await seedBase("old shared rules\n");

      const result = await applyDirectional({
        source: "claude-code",
        target: "github-copilot",
        projectDir: dir,
        level: "project",
        surfaces: ["instructions"],
      });

      const outcome = copilotOutcome(result.surfaceOutcomes);
      expect(outcome?.conflict).toBeDefined();
      // Local edit preserved.
      expect(await readFile(COPILOT_FILE, "utf-8")).toBe("locally tweaked\n");
    });

    it("force=true takes the source despite the divergence", async () => {
      mockFs({
        [TEST_HOME]: {},
        [dir]: {
          "CLAUDE.md": "new shared rules\n",
          ".github": { "copilot-instructions.md": "locally tweaked\n" },
        },
      });
      await seedBase("old shared rules\n");

      const result = await applyDirectional({
        source: "claude-code",
        target: "github-copilot",
        projectDir: dir,
        level: "project",
        surfaces: ["instructions"],
        force: true,
      });

      const outcome = copilotOutcome(result.surfaceOutcomes);
      expect(outcome?.conflict).toBeUndefined();
      expect(await readFile(COPILOT_FILE, "utf-8")).toBe("new shared rules\n");
    });

    it("converge threads force through to the single-state push", async () => {
      mockFs({
        [TEST_HOME]: {},
        [dir]: {
          "CLAUDE.md": "new shared rules\n",
          ".github": { "copilot-instructions.md": "locally tweaked\n" },
        },
      });
      await seedBase("old shared rules\n");

      const results = await converge({
        tools: ["claude-code", "github-copilot"],
        projectDir: dir,
        level: "project",
        surfaces: ["instructions"],
        force: true,
      });

      const conflicted = results
        .flatMap((r) => r.surfaceOutcomes)
        .some((o) => o.conflict);
      expect(conflicted).toBe(false);
      expect(await readFile(COPILOT_FILE, "utf-8")).toBe("new shared rules\n");
    });
  });

  describe("converge", () => {
    it("unions additive skills so both tools end with both items", async () => {
      mockFs({
        [dir]: {
          ".claude": {
            skills: {
              "from-claude": { "SKILL.md": skillFile("Claude-only skill") },
            },
          },
          ".codex": {
            skills: {
              "from-codex": { "SKILL.md": skillFile("Codex-only skill") },
            },
          },
        },
      });

      const results = await converge({
        tools: ["claude-code", "codex"],
        projectDir: dir,
        level: "project",
        surfaces: ["skills"],
      });

      // Two ordered, distinct pairs => two directional runs.
      expect(results).toHaveLength(2);

      // After convergence both tools hold the union of skills.
      expect(await listSkills(".claude")).toEqual([
        "from-claude",
        "from-codex",
      ]);
      expect(await listSkills(".codex")).toEqual(["from-claude", "from-codex"]);
    });
  });
});
