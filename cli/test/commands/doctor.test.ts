import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import {
  checkCapabilities,
  runDiagnostics,
  createDoctorCommand,
} from "@src/commands/doctor.js";
import type { SyncConfig } from "@src/types/config.js";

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
  });

  it("registers as the `doctor` command", () => {
    const cmd = createDoctorCommand();
    expect(cmd.name()).toBe("doctor");
  });
});
