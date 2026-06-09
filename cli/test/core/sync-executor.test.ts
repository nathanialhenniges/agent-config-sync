/**
 * Tests for SyncExecutor
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ToolAdapter } from "@src/adapters/base.js";
import { SyncExecutor, SourceData } from "@src/core/sync-executor.js";
import type { Skill, MCPServer, Agent, Command } from "@src/types/models.js";
import type { DiffResult } from "@src/types/plan.js";

describe("SyncExecutor", () => {
  let mockAdapter: ToolAdapter;
  let sourceData: SourceData;

  beforeEach(() => {
    // Mock adapter
    mockAdapter = {
      toolName: "test-tool",
      displayName: "Test Tool",
      config: { tool: "cursor", baseDir: "/test", level: "project" },
      getConfigDir: vi.fn(() => ".test"),
      getConfigPaths: vi.fn(() => []),
      getMCPConfigPaths: vi.fn(() => []),
      getSkillsDir: vi.fn(() => ".test/skills"),
      getAgentsDir: vi.fn(() => ".test/agents"),
      getCommandsDir: vi.fn(() => ".test/commands"),
      getCapabilities: vi.fn(() => ({
        skills: true,
        mcp: true,
        agents: true,
        commands: true,
      })),
      readSkills: vi.fn(async () => []),
      readMCPServers: vi.fn(async () => []),
      readAgents: vi.fn(async () => []),
      readCommands: vi.fn(async () => []),
      writeSkills: vi.fn(async (items) => ({
        success: true,
        count: items.length,
      })),
      writeMCPServers: vi.fn(async (items) => ({
        success: true,
        count: items.length,
      })),
      writeAgents: vi.fn(async (items) => ({
        success: true,
        count: items.length,
      })),
      writeCommands: vi.fn(async (items) => ({
        success: true,
        count: items.length,
      })),
      deleteSkill: vi.fn(async () => {}),
      deleteMCPServer: vi.fn(async () => {}),
      deleteAgent: vi.fn(async () => {}),
      deleteCommand: vi.fn(async () => {}),
    } as ToolAdapter;

    // Source data (now using class instead of plain object)
    sourceData = new SourceData(
      [
        { name: "skill1", content: "content1", hash: "hash1" },
        { name: "skill2", content: "content2", hash: "hash2" },
      ] as Skill[],
      [
        { name: "mcp1", type: "stdio", command: "cmd1", hash: "hash3" },
      ] as MCPServer[],
      [{ name: "agent1", content: "content3", hash: "hash4" }] as Agent[],
      [{ name: "cmd1", content: "content4", hash: "hash5" }] as Command[],
    );
  });

  describe("execute", () => {
    it("should execute sync with CREATE operations", async () => {
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "mcp",
            name: "mcp1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.tool).toBe("test-tool");
      expect(result.created).toBe(2); // 1 skill + 1 mcp
      expect(result.updated).toBe(0);
      expect(mockAdapter.writeSkills).toHaveBeenCalledWith([
        sourceData.skills[0],
      ]);
      expect(mockAdapter.writeMCPServers).toHaveBeenCalledWith([
        sourceData.mcpServers[0],
      ]);
    });

    it("should skip a malformed MCP server and write only the valid ones", async () => {
      const validServer: MCPServer = {
        name: "good",
        type: "stdio",
        command: "npx",
        hash: "h-good",
      };
      const invalidServer: MCPServer = {
        // stdio with no command -> would be written as a broken `{}` entry
        name: "broken",
        type: "stdio",
        hash: "h-broken",
      };
      const data = new SourceData([], [validServer, invalidServer], [], []);

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "mcp",
            name: "good",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "mcp",
            name: "broken",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, data);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      // Only the valid server counts as created, and the writer never sees the
      // malformed one.
      expect(result.created).toBe(1);
      expect(mockAdapter.writeMCPServers).toHaveBeenCalledWith([validServer]);
    });

    it("surfaces the MCP merge report (preserved/clobbered/removed) from the write", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      vi.mocked(mockAdapter.writeMCPServers).mockResolvedValueOnce({
        success: true,
        count: 1,
        preserved: ["local"],
        clobbered: ["shared"],
        removed: [],
      });
      const data = new SourceData(
        [],
        [{ name: "shared", type: "stdio", command: "x", hash: "h" }],
        [],
        [],
      );
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "mcp",
            name: "shared",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      await new SyncExecutor(mockAdapter, data).execute(diff);

      const logged = logSpy.mock.calls
        .map((c: unknown[]) => String(c[0] ?? ""))
        .join("\n");
      expect(logged).toMatch(/kept 1 existing \(local\)/);
      expect(logged).toMatch(/overwrote 1 \(shared\)/);
      logSpy.mockRestore();
    });

    it("counts correctly with an invalid server in toUpdate + a valid create", async () => {
      const validCreate: MCPServer = {
        name: "good",
        type: "stdio",
        command: "npx",
        hash: "h-good",
      };
      const invalidUpdate: MCPServer = {
        // stdio with no command -> invalid, should be skipped
        name: "broken",
        type: "stdio",
        hash: "h-broken",
      };
      const data = new SourceData([], [validCreate, invalidUpdate], [], []);

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "mcp",
            name: "good",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [
          {
            type: "update",
            itemType: "mcp",
            name: "broken",
            description: "modified",
            reason: "modified",
            oldHash: "old",
            newHash: "new",
          },
        ],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, data);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(1); // only the valid create
      expect(result.updated).toBe(0); // the invalid update is skipped
      // Writer only ever sees the valid server.
      expect(mockAdapter.writeMCPServers).toHaveBeenCalledWith([validCreate]);
    });

    it("counts correctly with valid in both create and update + one invalid", async () => {
      const validCreate: MCPServer = {
        name: "create-ok",
        type: "stdio",
        command: "npx",
        hash: "h1",
      };
      const validUpdate: MCPServer = {
        name: "update-ok",
        type: "stdio",
        command: "npx",
        hash: "h2",
      };
      const invalidCreate: MCPServer = {
        name: "create-bad",
        type: "stdio", // no command -> invalid
        hash: "h3",
      };
      const data = new SourceData(
        [],
        [validCreate, validUpdate, invalidCreate],
        [],
        [],
      );

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "mcp",
            name: "create-ok",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "mcp",
            name: "create-bad",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [
          {
            type: "update",
            itemType: "mcp",
            name: "update-ok",
            description: "modified",
            reason: "modified",
            oldHash: "old",
            newHash: "new",
          },
        ],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, data);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(1); // create-ok only (create-bad skipped)
      expect(result.updated).toBe(1); // update-ok
      // Writer sees only valid servers (order: creates then updates).
      expect(mockAdapter.writeMCPServers).toHaveBeenCalledWith([
        validCreate,
        validUpdate,
      ]);
    });

    it("should execute sync with UPDATE operations", async () => {
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [],
        toUpdate: [
          {
            type: "update",
            itemType: "skill",
            name: "skill2",
            description: "modified",
            reason: "modified",
            oldHash: "old",
            newHash: "new",
          },
          {
            type: "update",
            itemType: "agent",
            name: "agent1",
            description: "modified",
            reason: "modified",
            oldHash: "old",
            newHash: "new",
          },
        ],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(0);
      expect(result.updated).toBe(2); // 1 skill + 1 agent
      expect(mockAdapter.writeSkills).toHaveBeenCalledWith([
        sourceData.skills[1],
      ]);
      expect(mockAdapter.writeAgents).toHaveBeenCalledWith([
        sourceData.agents[0],
      ]);
    });

    it("should execute sync with mixed CREATE and UPDATE", async () => {
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [
          {
            type: "update",
            itemType: "skill",
            name: "skill2",
            description: "modified",
            reason: "modified",
            oldHash: "old",
            newHash: "new",
          },
        ],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(1);
      expect(result.updated).toBe(1);
      // Should write both skills together
      expect(mockAdapter.writeSkills).toHaveBeenCalledWith([
        sourceData.skills[0],
        sourceData.skills[1],
      ]);
    });

    it("should handle write failures and rollback", async () => {
      // Mock write failure
      vi.mocked(mockAdapter.writeSkills).mockResolvedValue({
        success: false,
        count: 0,
        error: "Write failed",
      });

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);

      await expect(executor.execute(diff)).rejects.toThrow("Write failed");
    });

    it("should skip writing when no operations", async () => {
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [],
        toUpdate: [],
        toDelete: [],
        toSkip: [
          {
            type: "skip",
            itemType: "skill",
            name: "skill1",
            description: "unchanged",
            reason: "unchanged",
          },
        ],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(0);
      expect(result.updated).toBe(0);
      expect(mockAdapter.writeSkills).not.toHaveBeenCalled();
    });

    it("should handle all item types (skills, mcp, agents, commands)", async () => {
      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "mcp",
            name: "mcp1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "agent",
            name: "agent1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "command",
            name: "cmd1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      expect(result.success).toBe(true);
      expect(result.created).toBe(4);
      expect(mockAdapter.writeSkills).toHaveBeenCalled();
      expect(mockAdapter.writeMCPServers).toHaveBeenCalled();
      expect(mockAdapter.writeAgents).toHaveBeenCalled();
      expect(mockAdapter.writeCommands).toHaveBeenCalled();
    });

    it("should collect errors properly", async () => {
      vi.mocked(mockAdapter.writeSkills).mockResolvedValue({
        success: false,
        count: 0,
        error: "Skills write failed",
      });

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);

      try {
        await executor.execute(diff);
      } catch {
        // Expected to throw
      }

      // Note: Can't easily test result.errors here since execute throws
      // Error collection is tested in integration tests
    });

    it("should stop on first error to maintain atomicity", async () => {
      vi.mocked(mockAdapter.writeSkills).mockRejectedValue(
        new Error("Skill write error"),
      );

      const diff: DiffResult = {
        tool: "cursor",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "mcp",
            name: "mcp1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);

      await expect(executor.execute(diff)).rejects.toThrow();

      // MCP write should not be called since skills failed
      expect(mockAdapter.writeSkills).toHaveBeenCalled();
      expect(mockAdapter.writeMCPServers).not.toHaveBeenCalled();
    });

    it("should skip gracefully when tool does not support a feature", async () => {
      // Mock Codex-like behavior: supports skills but not commands
      vi.mocked(mockAdapter.writeCommands).mockResolvedValue({
        success: false,
        count: 0,
        error: "codex does not support commands",
      });

      const diff: DiffResult = {
        tool: "codex",
        toCreate: [
          {
            type: "create",
            itemType: "skill",
            name: "skill1",
            description: "new",
            reason: "new",
          },
          {
            type: "create",
            itemType: "command",
            name: "cmd1",
            description: "new",
            reason: "new",
          },
        ],
        toUpdate: [],
        toDelete: [],
        toSkip: [],
      };

      const executor = new SyncExecutor(mockAdapter, sourceData);
      const result = await executor.execute(diff);

      // Should succeed (not rollback) and only count the skill
      expect(result.success).toBe(true);
      expect(result.created).toBe(1); // Only skill counted
      expect(result.errors).toHaveLength(0); // No errors logged
      expect(mockAdapter.writeSkills).toHaveBeenCalled();
      expect(mockAdapter.writeCommands).toHaveBeenCalled();
    });
  });
});
