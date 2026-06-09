import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { GitHubCopilotAdapter } from "@src/adapters/github-copilot.js";

describe("GitHubCopilotAdapter", () => {
  let adapter: GitHubCopilotAdapter;

  beforeEach(() => {
    mockFs({
      "/project": {
        ".github": { "copilot-instructions.md": "# Existing copilot rules\n" },
      },
      "/empty": {},
    });
    adapter = new GitHubCopilotAdapter({
      tool: "github-copilot",
      baseDir: "/project",
      level: "project",
    });
  });

  afterEach(() => mockFs.restore());

  it("declares instructions-only capabilities", () => {
    const caps = adapter.getCapabilities();
    expect(caps.instructions).toBe(true);
    expect(caps.mcp).toBe(false);
    expect(caps.skills).toBe(false);
  });

  it("detects via the copilot-instructions.md marker (not bare .github)", () => {
    expect(adapter.getDetectionPaths()).toEqual([
      ".github/copilot-instructions.md",
    ]);
  });

  describe("instructions", () => {
    it("reads copilot-instructions.md", async () => {
      expect(await adapter.readInstructions()).toBe(
        "# Existing copilot rules\n",
      );
    });

    it("writes copilot-instructions.md directly", async () => {
      const r = await adapter.writeInstructions("# New rules");
      expect(r.written).toContain("/project/.github/copilot-instructions.md");
      expect(
        await readFile("/project/.github/copilot-instructions.md", "utf-8"),
      ).toBe("# New rules\n");
    });

    it("returns null when no instruction file exists", async () => {
      const a = new GitHubCopilotAdapter({
        tool: "github-copilot",
        baseDir: "/empty",
        level: "project",
      });
      expect(await a.readInstructions()).toBeNull();
    });

    it("creates .github when writing in a fresh project", async () => {
      const a = new GitHubCopilotAdapter({
        tool: "github-copilot",
        baseDir: "/empty",
        level: "project",
      });
      await a.writeInstructions("# Fresh");
      expect(
        await readFile("/empty/.github/copilot-instructions.md", "utf-8"),
      ).toBe("# Fresh\n");
    });
  });

  it("treats MCP as a no-op (out of scope)", async () => {
    expect(await adapter.readMCPServers()).toEqual([]);
    const r = await adapter.writeMCPServers([]);
    expect(r.success).toBe(true);
    expect(r.count).toBe(0);
  });
});
