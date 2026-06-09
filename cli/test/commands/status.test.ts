import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  formatStatus,
  buildStatusReport,
  collectWouldWrite,
  createStatusCommand,
} from "@src/commands/status.js";
import type { AcsConfig, ToolName } from "@src/types/config.js";
import type { ItemType, Manifest } from "@src/types/manifest.js";
import type {
  DiffResult,
  Operation,
  OperationType,
  SyncPlan,
} from "@src/types/plan.js";

// Cross-platform test home
const TEST_HOME =
  process.platform === "win32" ? "C:\\Users\\test" : "/home/test";

// Mock os.homedir
vi.mock("node:os", () => ({
  homedir: () => TEST_HOME,
}));

// ── Command-level mocks ──────────────────────────────────────────────────────
// Shared mock fns (hoisted so the vi.mock factories below can reference them).
const mocks = vi.hoisted(() => ({
  ensureConfig: vi.fn(),
  loadManifest: vi.fn(),
  readSourceConfig: vi.fn(),
  calculateSyncDiff: vi.fn(),
  syncExtraSurfaces: vi.fn(),
  syncModuleInstructions: vi.fn(),
  pathExists: vi.fn(),
}));

vi.mock("@src/utils/config-initializer.js", () => ({
  ensureConfig: mocks.ensureConfig,
}));

vi.mock("@src/commands/sync.js", () => ({
  readSourceConfig: mocks.readSourceConfig,
  calculateSyncDiff: mocks.calculateSyncDiff,
}));

vi.mock("@src/core/extra-surfaces.js", () => ({
  syncExtraSurfaces: mocks.syncExtraSurfaces,
}));

vi.mock("@src/core/module-sync.js", () => ({
  syncModuleInstructions: mocks.syncModuleInstructions,
}));

vi.mock("@src/core/manifest-manager.js", async () => {
  const actual = await vi.importActual<
    typeof import("@src/core/manifest-manager.js")
  >("@src/core/manifest-manager.js");
  return { ...actual, loadManifest: mocks.loadManifest };
});

vi.mock("@src/utils/file-ops.js", async () => {
  const actual = await vi.importActual<typeof import("@src/utils/file-ops.js")>(
    "@src/utils/file-ops.js",
  );
  return { ...actual, pathExists: mocks.pathExists };
});

describe("Status Command", () => {
  const sampleConfig: AcsConfig = {
    version: "1.0.0",
    level: "project",
    source_tool: "claude-code",
    target_tools: ["cursor", "opencode"],
    sync_config: {
      skills: true,
      mcp: true,
    },
  };

  const sampleManifest: Manifest = {
    version: "1.0.0",
    last_synced: "2026-01-24T10:30:00.000Z",
    items: {
      "skill/test-skill": {
        type: "skill",
        name: "test-skill",
        hash: "hash123",
        last_synced: "2026-01-24T10:30:00.000Z",
        targets: {
          cursor: {
            synced: true,
            hash: "hash123",
            last_synced: "2026-01-24T10:30:00.000Z",
          },
          opencode: {
            synced: true,
            hash: "hash123",
            last_synced: "2026-01-24T10:30:00.000Z",
          },
        },
      },
      "mcp/postgres": {
        type: "mcp",
        name: "postgres",
        hash: "hash456",
        last_synced: "2026-01-24T10:30:00.000Z",
        targets: {
          cursor: {
            synced: true,
            hash: "hash456",
            last_synced: "2026-01-24T10:30:00.000Z",
          },
        },
      },
    },
  };

  describe("formatStatus", () => {
    it("should format status with source and target tools", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Configuration Status");
      expect(output).toContain("Source Tool:");
      expect(output).toContain("claude-code");
      expect(output).toContain("Target Tools:");
      expect(output).toContain("cursor");
      expect(output).toContain("opencode");
    });

    it("should display last sync time", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Last Sync:");
      expect(output).toContain("2026-01-24");
    });

    it("should show synced item counts", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Synced Items:");
      expect(output).toContain("Skills:");
      expect(output).toContain("1 items");
      expect(output).toContain("MCP Servers:");
      expect(output).toContain("1 items");
    });

    it("should show tool status for all configured tools", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Tool Status:");
      expect(output).toContain("claude-code");
      expect(output).toContain("(source)");
      expect(output).toContain("cursor");
      expect(output).toContain("opencode");
    });

    it("should show health status when up-to-date", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Health:");
      expect(output).toContain("All targets up-to-date");
      expect(output).toContain("No pending changes");
    });

    it("should warn about pending changes", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: true,
      });

      expect(output).toContain("Pending changes detected");
      expect(output).toContain("acs plan");
    });

    it("should handle never-synced state", () => {
      const neverSyncedManifest: Manifest = {
        version: "1.0.0",
        last_synced: "",
        items: {},
      };

      const output = formatStatus({
        config: sampleConfig,
        manifest: neverSyncedManifest,
        skillCount: 0,
        mcpCount: 0,
        pendingChanges: false,
      });

      expect(output).toContain("Never synced");
    });

    it("should show config file paths", () => {
      const output = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(output).toContain("Configuration:");
      expect(output).toContain(".acs.json");
      expect(output).toContain("Manifest:");
      expect(output).toContain(".acs");
      expect(output).toContain("cache");
      expect(output).toContain("manifest.json");
    });

    it("should indicate project vs user level", () => {
      const projectOutput = formatStatus({
        config: sampleConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(projectOutput).toContain("(Project)");

      const userConfig: AcsConfig = {
        ...sampleConfig,
        level: "user",
      };
      const userOutput = formatStatus({
        config: userConfig,
        manifest: sampleManifest,
        skillCount: 1,
        mcpCount: 1,
        pendingChanges: false,
      });

      expect(userOutput).toContain("(User)");
      expect(userOutput).toContain("~/.acs.json");
    });

    it("should display multiple target tools correctly", () => {
      const multiTargetConfig: AcsConfig = {
        ...sampleConfig,
        target_tools: ["cursor", "opencode"],
      };

      const output = formatStatus({
        config: multiTargetConfig,
        manifest: sampleManifest,
        skillCount: 2,
        mcpCount: 3,
        pendingChanges: false,
      });

      expect(output).toContain("cursor, opencode");
      expect(output).toContain("Skills:          2 items");
      expect(output).toContain("MCP Servers:     3 items");
    });

    it("should format relative time correctly", () => {
      // Test with a recent timestamp (a few hours ago)
      const recentDate = new Date();
      recentDate.setHours(recentDate.getHours() - 2);

      const recentManifest: Manifest = {
        version: "1.0.0",
        last_synced: recentDate.toISOString(),
        items: {},
      };

      const output = formatStatus({
        config: sampleConfig,
        manifest: recentManifest,
        skillCount: 0,
        mcpCount: 0,
        pendingChanges: false,
      });

      expect(output).toMatch(/2 hour.*ago/);
    });
  });

  describe("buildStatusReport", () => {
    const emptyDiff = (tool: ToolName): DiffResult => ({
      tool,
      toCreate: [],
      toUpdate: [],
      toDelete: [],
      toSkip: [],
    });

    const op = (
      type: OperationType,
      itemType: ItemType,
      name: string,
    ): Operation => ({
      type,
      itemType,
      name,
      description: `${type} ${itemType}/${name}`,
    });

    it("reports inSync when no target has pending operations", () => {
      const plan = {
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: {
          cursor: emptyDiff("cursor"),
          opencode: emptyDiff("opencode"),
        },
      } satisfies SyncPlan;

      const report = buildStatusReport(sampleConfig, sampleManifest, plan);

      expect(report.inSync).toBe(true);
      expect(report.summary).toEqual({ create: 0, update: 0, delete: 0 });
      expect(report.tools.cursor!.inSync).toBe(true);
      expect(report.source).toBe("claude-code");
      expect(report.targets).toEqual(["cursor", "opencode"]);
      expect(report.lastSynced).toBe("2026-01-24T10:30:00.000Z");
      // No extra surfaces enabled in sampleConfig -> not checked.
      expect(report.surfaces).toEqual({ checked: false, wouldWrite: [] });
    });

    it("aggregates per-tool drift and a summary when out of sync", () => {
      const plan = {
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: {
          cursor: {
            tool: "cursor",
            toCreate: [op("create", "mcp", "context7")],
            toUpdate: [],
            toDelete: [],
            toSkip: [],
          },
          opencode: emptyDiff("opencode"),
        },
      } satisfies SyncPlan;

      const report = buildStatusReport(sampleConfig, sampleManifest, plan);

      expect(report.inSync).toBe(false);
      expect(report.summary.create).toBe(1);
      expect(report.tools.cursor!.inSync).toBe(false);
      expect(report.tools.cursor!.create).toEqual([
        { itemType: "mcp", name: "context7" },
      ]);
      expect(report.tools.opencode!.inSync).toBe(true);
    });

    it("treats a missing diff for a target as in-sync (no ops)", () => {
      const plan = {
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: { cursor: emptyDiff("cursor") },
      } satisfies SyncPlan;

      const report = buildStatusReport(sampleConfig, sampleManifest, plan);
      expect(report.tools.opencode!.inSync).toBe(true);
      expect(report.inSync).toBe(true);
    });

    it("folds extra-surface drift into inSync (collections clean, surface dirty)", () => {
      const plan = {
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: {
          cursor: emptyDiff("cursor"),
          opencode: emptyDiff("opencode"),
        },
      } satisfies SyncPlan;

      const report = buildStatusReport(sampleConfig, sampleManifest, plan, {
        checked: true,
        wouldWrite: ["/project/AGENTS.md"],
      });

      // Collections are clean, but an extra surface would be written.
      expect(report.summary).toEqual({ create: 0, update: 0, delete: 0 });
      expect(report.inSync).toBe(false);
      expect(report.surfaces).toEqual({
        checked: true,
        wouldWrite: ["/project/AGENTS.md"],
      });
    });

    it("stays inSync when extra surfaces were checked but would write nothing", () => {
      const plan = {
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: { cursor: emptyDiff("cursor") },
      } satisfies SyncPlan;

      const report = buildStatusReport(sampleConfig, sampleManifest, plan, {
        checked: true,
        wouldWrite: [],
      });

      expect(report.inSync).toBe(true);
      expect(report.surfaces).toEqual({ checked: true, wouldWrite: [] });
    });
  });

  describe("collectWouldWrite", () => {
    it("de-duplicates and sorts written files, skipping skipped surfaces", () => {
      const files = collectWouldWrite([
        {
          surface: "instructions",
          tool: "cursor",
          written: ["/project/b.md", "/project/a.md"],
          unchanged: [],
          warnings: [],
        },
        {
          surface: "instructions",
          tool: "opencode",
          written: ["/project/a.md"],
          unchanged: [],
          warnings: [],
        },
        {
          surface: "settings",
          tool: "vscode",
          written: ["/project/should-be-ignored.json"],
          unchanged: [],
          warnings: [],
          skipped: "vscode does not support settings sync",
        },
      ]);

      expect(files).toEqual(["/project/a.md", "/project/b.md"]);
    });

    it("returns an empty array when nothing would be written", () => {
      expect(collectWouldWrite([])).toEqual([]);
    });
  });

  describe("statusCommand (via createStatusCommand)", () => {
    const emptyDiff = (tool: ToolName): DiffResult => ({
      tool,
      toCreate: [],
      toUpdate: [],
      toDelete: [],
      toSkip: [],
    });

    const createOp: Operation = {
      type: "create",
      itemType: "mcp",
      name: "context7",
      description: "create mcp/context7",
    };

    let logSpy: ReturnType<typeof vi.spyOn>;
    let errorSpy: ReturnType<typeof vi.spyOn>;
    const originalExitCode = process.exitCode;

    /** Run `acs status` with the given flags through the real command wiring. */
    async function runStatus(...flags: string[]): Promise<void> {
      // createStatusCommand() returns the `status` command itself, so parse the
      // flags as its own argv (from: "user" => array is the user-supplied args).
      await createStatusCommand().parseAsync(flags, { from: "user" });
    }

    /** Combined stdout from all console.log calls. */
    function stdout(): string {
      return logSpy.mock.calls
        .map((c: unknown[]) => String(c[0] ?? ""))
        .join("\n");
    }

    beforeEach(() => {
      vi.clearAllMocks();
      process.exitCode = undefined;

      // Default happy-path: config exists, in sync, no extra surfaces.
      mocks.pathExists.mockResolvedValue(true);
      mocks.ensureConfig.mockResolvedValue(sampleConfig);
      mocks.loadManifest.mockResolvedValue(sampleManifest);
      mocks.readSourceConfig.mockResolvedValue({
        skills: [],
        mcpServers: [],
        agents: [],
        commands: [],
      });
      mocks.calculateSyncDiff.mockResolvedValue({
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: {
          cursor: emptyDiff("cursor"),
          opencode: emptyDiff("opencode"),
        },
      } satisfies SyncPlan);
      mocks.syncExtraSurfaces.mockResolvedValue([]);
      mocks.syncModuleInstructions.mockResolvedValue([]);

      logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      process.exitCode = originalExitCode;
    });

    it("--json writes ONLY valid JSON to stdout with inSync true when clean", async () => {
      await runStatus("--json");

      // Exactly one stdout write, and it must parse as JSON (no stray lines).
      expect(logSpy).toHaveBeenCalledTimes(1);
      const out = stdout();
      const parsed = JSON.parse(out) as { inSync: boolean };
      expect(parsed.inSync).toBe(true);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it("--json --exit-code sets exit code 1 on collection drift", async () => {
      mocks.calculateSyncDiff.mockResolvedValue({
        source_tool: "claude-code",
        timestamp: "2026-01-24T10:30:00.000Z",
        diffs: {
          cursor: { ...emptyDiff("cursor"), toCreate: [createOp] },
          opencode: emptyDiff("opencode"),
        },
      } satisfies SyncPlan);

      await runStatus("--json", "--exit-code");

      const parsed = JSON.parse(stdout()) as { inSync: boolean };
      expect(parsed.inSync).toBe(false);
      expect(process.exitCode).toBe(1);
    });

    it("--exit-code exits 0 when everything is in sync", async () => {
      await runStatus("--exit-code");
      expect(process.exitCode).toBeUndefined();
    });

    it("--exit-code exits 1 when an extra surface would be written", async () => {
      // Enable instructions so the extra-surface dry-run runs.
      mocks.ensureConfig.mockResolvedValue({
        ...sampleConfig,
        sync_config: { skills: true, mcp: true, instructions: true },
      });
      mocks.syncExtraSurfaces.mockResolvedValue([
        {
          surface: "instructions",
          tool: "cursor",
          written: ["/home/test/AGENTS.md"],
          unchanged: [],
          warnings: [],
        },
      ]);

      await runStatus("--json", "--exit-code");

      const parsed = JSON.parse(stdout()) as {
        inSync: boolean;
        summary: { create: number; update: number; delete: number };
        surfaces: { checked: boolean; wouldWrite: string[] };
      };
      // Collection diff is clean, but the extra surface flips the gate.
      expect(parsed.summary).toEqual({ create: 0, update: 0, delete: 0 });
      expect(parsed.surfaces).toEqual({
        checked: true,
        wouldWrite: ["/home/test/AGENTS.md"],
      });
      expect(parsed.inSync).toBe(false);
      expect(process.exitCode).toBe(1);
    });

    it("does not evaluate extra surfaces when none are enabled", async () => {
      await runStatus("--json");
      expect(mocks.syncExtraSurfaces).not.toHaveBeenCalled();
      expect(mocks.syncModuleInstructions).not.toHaveBeenCalled();
      const parsed = JSON.parse(stdout()) as {
        surfaces: { checked: boolean };
      };
      expect(parsed.surfaces.checked).toBe(false);
    });

    it("--prune passes prune mode into the diff calculation", async () => {
      await runStatus("--prune", "--json");
      expect(mocks.calculateSyncDiff).toHaveBeenCalledTimes(1);
      // mode is the 5th positional arg of calculateSyncDiff.
      const mode = mocks.calculateSyncDiff.mock.calls[0]![4];
      expect(mode).toBe("prune");
    });

    it("defaults to safe mode without --prune", async () => {
      await runStatus("--json");
      const mode = mocks.calculateSyncDiff.mock.calls[0]![4];
      expect(mode).toBe("safe");
    });

    it("--json emits a JSON error (never prompts) when config is missing", async () => {
      mocks.pathExists.mockResolvedValue(false);

      await runStatus("--json");

      // Never reached the interactive init path.
      expect(mocks.ensureConfig).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledTimes(1);
      const parsed = JSON.parse(stdout()) as { error: string };
      expect(parsed.error).toContain("Configuration file not found");
      expect(process.exitCode).toBe(1);
    });

    it("--json emits a JSON error object on the catch path", async () => {
      mocks.calculateSyncDiff.mockRejectedValue(new Error("boom"));

      await runStatus("--json");

      // Only JSON on stdout, error object parses cleanly.
      const parsed = JSON.parse(stdout()) as { error: string };
      expect(parsed.error).toBe("boom");
      expect(errorSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });
  });
});
