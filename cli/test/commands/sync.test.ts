import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import mockFs from "mock-fs";
import type FileSystem from "mock-fs/lib/filesystem.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  readSourceConfig,
  calculateSyncDiff,
  executeSyncPlan,
  syncCommand,
  updateManifestAfterSync,
} from "@src/commands/sync.js";
import type { AcsConfig, ToolName } from "@src/types/config.js";
import { ensureConfig } from "@src/utils/config-initializer.js";

// Cross-platform test paths
const TEST_HOME =
  process.platform === "win32" ? "C:\\Users\\test" : "/home/test";
const TEST_PROJECT = process.platform === "win32" ? "C:\\project" : "/project";

// Calculate hash for test project path
const getHash = (path: string): string => {
  const resolved = resolve(path);
  return createHash("sha256").update(resolved).digest("hex").slice(0, 16);
};

const PROJECT_HASH = getHash(TEST_PROJECT);

// Mock os.homedir
vi.mock("node:os", () => ({
  homedir: () => TEST_HOME,
}));

// Mock inquirer to avoid prompts during tests
vi.mock("inquirer", () => ({
  default: {
    prompt: vi.fn().mockResolvedValue({ shouldInit: false }),
  },
}));

// Use the real config-initializer (acs is English-only; no language prompt).
vi.mock("@src/utils/config-initializer.js", async () => {
  const actual = await vi.importActual<
    typeof import("@src/utils/config-initializer.js")
  >("@src/utils/config-initializer.js");
  return {
    ...actual,
  };
});

describe("Sync Command", () => {
  const sampleConfig: AcsConfig = {
    version: "1.0.0",
    level: "project",
    source_tool: "claude-code",
    target_tools: ["cursor"],
    sync_config: {
      skills: true,
      mcp: true,
    },
  };

  beforeEach(() => {
    const mockFsConfig: FileSystem.DirectoryItems = {
      [TEST_HOME]: {
        // Add user-level config with language to avoid prompts
        ".acs.json": JSON.stringify({
          version: "1.0.0",
          level: "user",
          language: "en",
        }),
        ".acs": {
          cache: {
            [PROJECT_HASH]: {
              "manifest.json": JSON.stringify({
                version: "1.0.0",
                last_synced: "",
                items: {},
              }),
            },
          },
        },
      },
      [TEST_PROJECT]: {
        ".acs.json": JSON.stringify(sampleConfig),
        ".claude": {
          skills: {
            "test-skill": {
              "SKILL.md": "# Test Skill\n\nA test skill",
            },
          },
          ".mcp.json": JSON.stringify({
            mcpServers: {
              postgres: {
                command: "npx",
                args: ["-y", "@modelcontextprotocol/server-postgres"],
              },
            },
          }),
        },
        ".cursor": {},
      },
    };

    mockFs(mockFsConfig);
  });

  afterEach(() => {
    mockFs.restore();
    vi.restoreAllMocks();
  });

  describe("Configuration Loading", () => {
    it("should load project config", async () => {
      const config = await ensureConfig(TEST_PROJECT, false);

      expect(config.source_tool).toBe("claude-code");
      expect(config.target_tools).toEqual(["cursor"]);
    });

    it("should throw error if config not found", async () => {
      const TEST_EMPTY = process.platform === "win32" ? "C:\\empty" : "/empty";
      const mockFsConfig: FileSystem.DirectoryItems = {
        [TEST_EMPTY]: {},
      };
      mockFs(mockFsConfig);

      await expect(ensureConfig(TEST_EMPTY, false)).rejects.toThrow();
    });
  });

  describe("Sync Execution", () => {
    it("should read source configurations", async () => {
      const result = await readSourceConfig(
        "claude-code",
        TEST_PROJECT,
        "project",
      );

      expect(result.skills.length).toBeGreaterThan(0);
      expect(result.skills[0]?.name).toBe("test-skill");
    });

    it("rejects conflicting writable skill candidates from one source tool", async () => {
      mockFs({
        [TEST_HOME]: {
          ".acs.json": JSON.stringify({
            version: "1.0.0",
            level: "user",
          }),
        },
        [TEST_PROJECT]: {
          ".git": {},
          ".agents": {
            skills: {
              deploy: {
                "SKILL.md": "# Shared deploy\n\nUse the shared workflow.",
              },
            },
          },
          ".codex": {
            skills: {
              deploy: {
                "SKILL.md": "# Legacy deploy\n\nUse the legacy workflow.",
              },
            },
          },
        },
      });

      await expect(
        readSourceConfig("codex", TEST_PROJECT, "project"),
      ).rejects.toThrow(/conflicting writable skill candidates.*deploy/i);
    });

    it("should calculate diff for targets", async () => {
      const sourceSkills = [
        { name: "test-skill", content: "test", hash: "hash123" },
      ];
      const sourceMCP = [
        {
          name: "postgres",
          type: "stdio" as const,
          command: "npx",
          hash: "hash456",
        },
      ];

      const plan = await calculateSyncDiff(
        {
          skills: sourceSkills,
          mcpServers: sourceMCP,
          agents: [],
          commands: [],
        },
        "claude-code",
        ["cursor"],
        {
          version: "1.0.0",
          last_synced: "",
          items: {},
        },
        "safe",
        { skills: true, mcp: true, agents: false, commands: false },
        "/project",
        "project",
      );

      expect(plan.diffs.cursor).toBeDefined();
    });

    it("honors declarative include/exclude filters in the plan", async () => {
      const plan = await calculateSyncDiff(
        {
          skills: [
            { name: "keep", content: "x", hash: "h1" },
            { name: "drop-wip", content: "y", hash: "h2" },
          ],
          mcpServers: [],
          agents: [],
          commands: [],
        },
        "claude-code",
        ["cursor"],
        { version: "1.0.0", last_synced: "", items: {} },
        "safe",
        { skills: true, mcp: false, agents: false, commands: false },
        "/project",
        "project",
        { skills: { exclude: ["*-wip"] } },
      );

      const created = plan.diffs.cursor!.toCreate.map((o) => o.name);
      expect(created).toContain("keep");
      expect(created).not.toContain("drop-wip");
    });

    it("should execute sync operations for safe mode", async () => {
      const plan = {
        source_tool: "claude-code" as ToolName,
        diffs: {
          cursor: {
            tool: "cursor" as const,
            toCreate: [
              {
                type: "create" as const,
                itemType: "skill" as const,
                name: "test-skill",
                description: "New skill",
              },
            ],
            toUpdate: [],
            toDelete: [],
            toSkip: [],
          },
        },
        timestamp: new Date().toISOString(),
      };

      const sourceData = {
        skills: [{ name: "test-skill", content: "# Test", hash: "hash123" }],
        mcpServers: [],
        agents: [],
        commands: [],
      };

      const result = await executeSyncPlan(
        plan,
        sourceData,
        "TEST_PROJECT",
        "project",
      );

      expect(result.cursor?.success).toBe(true);
    });

    it("reports per-target results on partial failure without aborting others", async () => {
      // `.cursor` is a FILE, so cursor's writes fail; `.codex` is a real dir and succeeds.
      mockFs.restore();
      mockFs({
        [TEST_PROJECT]: {
          ".cursor": "not a directory",
          ".codex": {},
        },
      });

      const plan = {
        source_tool: "claude-code" as ToolName,
        diffs: {
          cursor: {
            tool: "cursor" as const,
            toCreate: [
              {
                type: "create" as const,
                itemType: "mcp" as const,
                name: "postgres",
                description: "",
              },
            ],
            toUpdate: [],
            toDelete: [],
            toSkip: [],
          },
          codex: {
            tool: "codex" as const,
            toCreate: [
              {
                type: "create" as const,
                itemType: "mcp" as const,
                name: "postgres",
                description: "",
              },
            ],
            toUpdate: [],
            toDelete: [],
            toSkip: [],
          },
        },
        timestamp: new Date().toISOString(),
      };

      const sourceData = {
        skills: [],
        mcpServers: [
          {
            name: "postgres",
            type: "stdio" as const,
            command: "npx",
            hash: "h",
          },
        ],
        agents: [],
        commands: [],
      };

      // Must NOT throw on the first failure; both targets are reported.
      const results = await executeSyncPlan(
        plan,
        sourceData,
        TEST_PROJECT,
        "project",
      );

      expect(results.codex?.success).toBe(true); // succeeded target kept
      expect(results.cursor?.success).toBe(false); // failed target reported
      expect((results.cursor?.errors.length ?? 0) > 0).toBe(true);
    });
  });

  describe("Dry Run Mode", () => {
    it("should not execute operations in dry-run mode", async () => {
      // Mock console and process.exit to suppress output
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

      await syncCommand({
        dryRun: true,
        prune: false,
        user: false,
      });

      // Verify no files were written to cursor
      await expect(
        readFile(
          join(TEST_PROJECT, ".cursor", "skills", "test-skill", "SKILL.md"),
          "utf-8",
        ),
      ).rejects.toThrow();
    });
  });

  describe("Prune Mode", () => {
    it("should include delete operations in prune mode", async () => {
      const manifest = {
        version: "2.0.0",
        last_synced: "",
        items: {
          "skill/old-skill": {
            type: "skill" as const,
            name: "old-skill",
            hash: "old-hash",
            last_synced: "",
            targets: {
              cursor: {
                synced: true,
                hash: "old-hash",
                last_synced: "",
                placement: {
                  ownedByAcs: true as const,
                  tool: "cursor" as const,
                  destinationRootId: "cursor:project:native",
                  destinationPath: "/project/.cursor/skills/old-skill",
                  scope: "project" as const,
                  mode: "copy" as const,
                },
              },
            },
          },
        },
      };

      const plan = await calculateSyncDiff(
        {
          skills: [], // No skills in source
          mcpServers: [],
          agents: [],
          commands: [],
        },
        "claude-code",
        ["cursor"],
        manifest,
        "prune",
        { skills: true, mcp: true, agents: false, commands: false },
        "/project",
        "project",
      );

      expect(plan.diffs.cursor?.toDelete.length).toBeGreaterThan(0);
    });
  });

  describe("Manifest Updates", () => {
    it("should update manifest after successful sync", async () => {
      const operations = {
        created: [
          { type: "skill" as const, name: "test-skill", hash: "hash123" },
        ],
        updated: [],
        deleted: [],
      };

      await updateManifestAfterSync(operations, "cursor", TEST_PROJECT);

      const manifestPath = join(
        TEST_HOME,
        ".acs",
        "cache",
        PROJECT_HASH,
        "manifest.json",
      );
      const content = await readFile(manifestPath, "utf-8");
      const manifest = JSON.parse(content);

      expect(manifest.items["skill/test-skill"]).toBeDefined();
      expect(manifest.version).toBe("2.0.0");
      expect(
        manifest.items["skill/test-skill"].targets.cursor.placement,
      ).toMatchObject({
        ownedByAcs: true,
        tool: "cursor",
        destinationRootId: "cursor:project:native",
        scope: "project",
        mode: "copy",
        destinationPath: join(TEST_PROJECT, ".cursor", "skills", "test-skill"),
      });
    });
  });

  describe("Error Handling", () => {
    it("should handle missing source directory gracefully", async () => {
      const invalidConfig: AcsConfig = {
        version: "1.0.0",
        level: "project",
        source_tool: "claude-code",
        target_tools: ["cursor"],
        sync_config: {
          skills: true,
          mcp: true,
        },
      };

      mockFs({
        "/invalid": {
          ".acs.json": JSON.stringify(invalidConfig),
          // No .claude directory - adapters should return empty arrays
        },
      });

      const result = await readSourceConfig(
        "claude-code",
        "/invalid",
        "project",
      );

      // Adapters gracefully return empty arrays when directories don't exist
      expect(result.skills).toEqual([]);
      expect(result.mcpServers).toEqual([]);
    });

    it("should handle manifest load errors gracefully", async () => {
      const mockFsConfig: FileSystem.DirectoryItems = {
        [TEST_HOME]: {
          // Add user-level config with language to avoid prompts
          ".acs.json": JSON.stringify({
            version: "1.0.0",
            level: "user",
            language: "en",
          }),
          ".acs": {
            cache: {
              [PROJECT_HASH]: {
                "manifest.json": "{ invalid json",
              },
            },
          },
        },
        [TEST_PROJECT]: {
          ".acs.json": JSON.stringify(sampleConfig),
          ".claude": {
            skills: {},
          },
        },
      };
      mockFs(mockFsConfig);

      // Should not throw, should handle gracefully
      const config = await ensureConfig(TEST_PROJECT, false);
      expect(config).toBeDefined();
    });
  });
});
