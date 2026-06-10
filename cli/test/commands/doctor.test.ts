import { readFile } from "node:fs/promises";
import { join } from "node:path";
import mockFs from "mock-fs";
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  checkCapabilities,
  runDiagnostics,
  runDoctorFix,
  createDoctorCommand,
} from "@src/commands/doctor.js";
import type { SyncConfig } from "@src/types/config.js";

// Keep the manifest cache inside the mock filesystem (manifest-manager uses
// os.homedir()). Mirrors the approach in sync.test.ts.
const FIX_HOME = "/home/fixtest";
vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return {
    ...actual,
    homedir: () => FIX_HOME,
    default: { ...actual, homedir: () => FIX_HOME },
  };
});

/** A project with one source MCP server that the target does not yet have. */
function driftedProject() {
  return {
    [FIX_HOME]: { ".acs": { cache: {} } },
    "/proj": {
      ".acs.json": JSON.stringify({
        version: "1.0",
        level: "project",
        source_tool: "claude-code",
        target_tools: ["cursor"],
        sync_config: { skills: false, mcp: true },
      }),
      ".mcp.json": JSON.stringify({
        mcpServers: {
          postgres: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
          },
        },
      }),
      ".cursor": {},
    },
  };
}

const allOn: SyncConfig = {
  skills: true,
  mcp: true,
  agents: true,
  commands: true,
  instructions: true,
  settings: true,
};

describe("doctor", () => {
  afterEach(() => mockFs.restore());

  describe("checkCapabilities", () => {
    it("warns for each enabled surface a target can't accept", () => {
      // vscode supports mcp only -> warns for skills/agents/commands/instructions/settings
      const checks = checkCapabilities(["vscode"], allOn, "/p", "project");
      const warned = checks
        .filter((c) => c.level === "warn")
        .map((c) => c.message);
      expect(warned.some((m) => m.includes("instructions"))).toBe(true);
      expect(warned.some((m) => m.includes("skills"))).toBe(true);
      // It does NOT warn about mcp (vscode supports it)
      expect(warned.some((m) => m.includes("'mcp'"))).toBe(false);
    });

    it("reports ok when every enabled surface is supported", () => {
      // claude-code supports skills+mcp; only enable those
      const checks = checkCapabilities(
        ["claude-code"],
        { skills: true, mcp: true },
        "/p",
        "project",
      );
      expect(checks).toHaveLength(1);
      expect(checks[0]!.level).toBe("ok");
    });
  });

  describe("runDiagnostics", () => {
    it("reports a config error when no .acs.json exists", async () => {
      mockFs({ "/empty": {} });
      const result = await runDiagnostics("/empty", "project");
      expect(result.errorCount).toBeGreaterThan(0);
      const cfg = result.sections.find((s) => s.title === "Configuration");
      expect(cfg!.checks[0]!.level).toBe("error");
    });

    it("flags a capability mismatch as a warning for a valid config", async () => {
      mockFs({
        "/proj": {
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["vscode"],
            sync_config: { skills: false, mcp: true, instructions: true },
          }),
          ".mcp.json": JSON.stringify({ mcpServers: {} }),
          "CLAUDE.md": "# rules\n",
        },
      });
      const result = await runDiagnostics("/proj", "project");
      const caps = result.sections.find((s) => s.title === "Capabilities");
      expect(caps).toBeDefined();
      // vscode can't do instructions -> a warning
      expect(
        caps!.checks.some(
          (c) => c.level === "warn" && c.message.includes("instructions"),
        ),
      ).toBe(true);
    });

    it("detects a broken skills symlink as an error", async () => {
      mockFs({
        "/proj": {
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["cursor"],
            sync_config: { skills: true, mcp: false },
          }),
          ".claude": {
            // symlink to a non-existent target
            skills: mockFs.symlink({ path: "/nonexistent-skills" }),
          },
        },
      });
      const result = await runDiagnostics("/proj", "project");
      const links = result.sections.find((s) => s.title === "Symlinks");
      expect(links).toBeDefined();
      expect(
        links!.checks.some(
          (c) => c.level === "error" && c.message.includes("broken"),
        ),
      ).toBe(true);
    });

    it("surfaces symlink health warnings in the Symlinks section", async () => {
      mockFs({
        "/proj": {
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["cursor"],
            sync_config: { skills: true, mcp: false },
            use_symlinks_for_skills: true,
          }),
          ".claude": {
            skills: { "s/SKILL.md": "# S" },
          },
          // healthy symlink target -> source
          ".cursor": {
            skills: mockFs.symlink({ path: "/proj/.claude/skills" }),
          },
        },
      });
      const result = await runDiagnostics("/proj", "project", {
        symlinkProbes: {
          // simulate a git-ignored source so a warning is produced
          isGitIgnored: async () => true,
          isCrossDevice: async () => false,
          canSymlink: async () => true,
        },
      });
      const links = result.sections.find((s) => s.title === "Symlinks");
      expect(links).toBeDefined();
      expect(
        links!.checks.some(
          (c) => c.level === "warn" && /ignore|track/i.test(c.message),
        ),
      ).toBe(true);
    });

    it("reports skill roots, legacy placements, disabled skills, and conflicts", async () => {
      mockFs({
        [FIX_HOME]: { ".acs": { cache: {} } },
        "/proj": {
          ".git": {},
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "codex",
            target_tools: ["claude-code"],
            sync_config: { skills: true, mcp: false },
          }),
          ".agents": {
            skills: {
              deploy: { "SKILL.md": "canonical" },
              disabled: { "SKILL.md": "disabled" },
            },
          },
          ".codex": {
            "config.toml": `[[skills.config]]
path = "/proj/.agents/skills/disabled/SKILL.md"
enabled = false
`,
            skills: {
              deploy: { "SKILL.md": "legacy conflict" },
            },
          },
          ".claude": {},
        },
      });

      const result = await runDiagnostics("/proj", "project");
      const skills = result.sections.find(
        (section) => section.title === "Skill inventory",
      );
      const messages = skills?.checks.map((check) => check.message) ?? [];

      expect(
        messages.some((message) => message.includes("codex:project:shared:0")),
      ).toBe(true);
      expect(messages.some((message) => /1 legacy/i.test(message))).toBe(true);
      expect(messages.some((message) => /1 disabled/i.test(message))).toBe(
        true,
      );
      expect(
        messages.some((message) => /conflict.*deploy/i.test(message)),
      ).toBe(true);
    });
  });

  describe("runDoctorFix", () => {
    it("read-only diagnostics write nothing (no --fix)", async () => {
      mockFs(driftedProject());
      const before = await readFile("/proj/.cursor/.gitkeep", "utf-8").catch(
        () => null,
      );
      // Diagnostics report drift but must not create the cursor mcp file.
      await runDiagnostics("/proj", "project");
      const cursorMcp = await readFile("/proj/.cursor/mcp.json", "utf-8").catch(
        () => null,
      );
      expect(cursorMcp).toBeNull();
      expect(before).toBeNull();
    });

    it("--fix reconciles drift; a follow-up diagnostic is clean", async () => {
      mockFs(driftedProject());

      // Before: drift is reported for cursor.
      const pre = await runDiagnostics("/proj", "project");
      const preDrift = pre.sections.find(
        (s) => s.title === "Drift (vs source)",
      );
      expect(
        preDrift!.checks.some(
          (c) => c.level === "warn" && c.message.includes("cursor"),
        ),
      ).toBe(true);

      // Fix it.
      await runDoctorFix("/proj", "project");

      // The reconciling sync wrote the cursor mcp config.
      const cursorMcp = await readFile(
        join("/proj", ".cursor", "mcp.json"),
        "utf-8",
      );
      expect(cursorMcp).toContain("postgres");

      // After: follow-up diagnostic shows cursor in sync.
      const post = await runDiagnostics("/proj", "project");
      const postDrift = post.sections.find(
        (s) => s.title === "Drift (vs source)",
      );
      expect(
        postDrift!.checks.some(
          (c) => c.level === "ok" && c.message.includes("cursor"),
        ),
      ).toBe(true);
      expect(
        postDrift!.checks.some(
          (c) => c.level === "warn" && c.message.includes("cursor"),
        ),
      ).toBe(false);
    });

    it("--fix repairs a broken skill symlink", async () => {
      mockFs({
        [FIX_HOME]: { ".acs": { cache: {} } },
        "/proj": {
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["cursor"],
            sync_config: { skills: true, mcp: false },
          }),
          ".claude": {
            skills: { "s/SKILL.md": "# S" },
          },
          ".cursor": {
            // broken: points at a path that does not exist
            skills: mockFs.symlink({ path: "/proj/.does-not-exist" }),
          },
        },
      });

      // Confirm it is broken first.
      const pre = await runDiagnostics("/proj", "project");
      const preLinks = pre.sections.find((s) => s.title === "Symlinks");
      expect(
        preLinks!.checks.some(
          (c) => c.level === "error" && c.message.includes("broken"),
        ),
      ).toBe(true);

      const report = await runDoctorFix("/proj", "project");
      expect(report.repairedSymlinks).toContain("cursor");

      // The cursor skills link now resolves to the source skills dir.
      const { resolveSymlink, isSymlink } =
        await import("@src/utils/file-ops.js");
      expect(await isSymlink("/proj/.cursor/skills")).toBe(true);
      expect(await resolveSymlink("/proj/.cursor/skills")).toBe(
        "/proj/.claude/skills",
      );
    });

    it("--fix with nothing wrong is a no-op (empty report)", async () => {
      mockFs({
        [FIX_HOME]: { ".acs": { cache: {} } },
        "/proj": {
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["cursor"],
            sync_config: { skills: false, mcp: true },
          }),
          // no servers in source -> nothing to sync
          ".mcp.json": JSON.stringify({ mcpServers: {} }),
          ".cursor": {},
        },
      });

      const report = await runDoctorFix("/proj", "project");
      expect(report.syncedTargets).toEqual([]);
      expect(report.repairedSymlinks).toEqual([]);
      expect(report.itemsWritten).toBe(0);
      expect(report.details).toEqual([]);

      // Nothing was written.
      const cursorMcp = await readFile("/proj/.cursor/mcp.json", "utf-8").catch(
        () => null,
      );
      expect(cursorMcp).toBeNull();
    });

    it("--fix reports what it repaired (counts / item names)", async () => {
      mockFs(driftedProject());

      const report = await runDoctorFix("/proj", "project");

      expect(report.syncedTargets).toContain("cursor");
      expect(report.itemsWritten).toBeGreaterThan(0);
      // a human-readable detail mentioning the target tool
      expect(report.details.some((d) => d.includes("cursor"))).toBe(true);
    });

    it("--fix explicitly migrates a legacy Codex target before syncing it", async () => {
      mockFs({
        [FIX_HOME]: { ".acs": { cache: {} } },
        "/proj": {
          ".git": {},
          ".acs.json": JSON.stringify({
            version: "1.0",
            level: "project",
            source_tool: "claude-code",
            target_tools: ["codex"],
            sync_config: { skills: true, mcp: false },
          }),
          ".claude": {
            skills: {
              deploy: { "SKILL.md": "current workflow" },
            },
          },
          ".codex": {
            skills: {
              deploy: { "SKILL.md": "legacy workflow" },
            },
          },
        },
      });

      const report = await runDoctorFix("/proj", "project");

      expect(report.migratedLegacySkills).toEqual(["codex:deploy"]);
      expect(
        await readFile("/proj/.agents/skills/deploy/SKILL.md", "utf-8"),
      ).toContain("current workflow");
      await expect(
        readFile("/proj/.codex/skills/deploy/SKILL.md", "utf-8"),
      ).rejects.toThrow();
    });
  });

  it("registers as the `doctor` command", () => {
    const cmd = createDoctorCommand();
    expect(cmd.name()).toBe("doctor");
  });

  it("exposes a `--fix` option", () => {
    const cmd = createDoctorCommand();
    expect(cmd.options.some((o) => o.long === "--fix")).toBe(true);
  });
});
