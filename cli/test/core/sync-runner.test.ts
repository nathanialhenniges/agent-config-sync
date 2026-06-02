/**
 * Tests for the composable sync runner (applyDirectional + converge).
 *
 * These exercise the real engines through mock-fs: a project-level
 * claude-code <-> codex setup with .claude/.codex dirs, a root .mcp.json,
 * and codex's config.toml.
 */

import { readFile, readdir } from "node:fs/promises";
import mockFs from "mock-fs";
import { afterEach, describe, expect, it } from "vitest";
import { applyDirectional, converge } from "@src/core/sync-runner.js";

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
