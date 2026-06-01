import { describe, expect, it } from "vitest";
import type { AdapterConfig } from "@src/adapters/base.js";
import { ClaudeCodeAdapter } from "@src/adapters/claude-code.js";
import { CodexAdapter } from "@src/adapters/codex.js";
import { CursorAdapter } from "@src/adapters/cursor.js";

function cfg(tool: AdapterConfig["tool"], level: AdapterConfig["level"]) {
  return { tool, baseDir: "/home", level } as AdapterConfig;
}

describe("instruction paths & capability", () => {
  it("Claude Code reads CLAUDE.md (project) / .claude/CLAUDE.md (user)", () => {
    expect(
      new ClaudeCodeAdapter(
        cfg("claude-code", "project"),
      ).getInstructionPaths(),
    ).toEqual(["CLAUDE.md"]);
    expect(
      new ClaudeCodeAdapter(cfg("claude-code", "user")).getInstructionPaths(),
    ).toEqual([".claude/CLAUDE.md"]);
    expect(
      new ClaudeCodeAdapter(cfg("claude-code", "project")).getCapabilities()
        .instructions,
    ).toBe(true);
  });

  it("Codex reads AGENTS.md (project) / .codex/AGENTS.md (user)", () => {
    expect(
      new CodexAdapter(cfg("codex", "project")).getInstructionPaths(),
    ).toEqual(["AGENTS.md"]);
    expect(
      new CodexAdapter(cfg("codex", "user")).getInstructionPaths(),
    ).toEqual([".codex/AGENTS.md"]);
    expect(
      new CodexAdapter(cfg("codex", "project")).getCapabilities().instructions,
    ).toBe(true);
  });

  it("adapters without an instruction file return [] and no capability", () => {
    const cursor = new CursorAdapter(cfg("cursor", "project"));
    expect(cursor.getInstructionPaths()).toEqual([]);
    expect(cursor.getCapabilities().instructions).toBeFalsy();
  });
});
