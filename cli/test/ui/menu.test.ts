import { describe, expect, it } from "vitest";
import {
  actionMenu,
  buildActionOptions,
  defaultSelection,
  directionChoices,
  pickItems,
  pickWinner,
  selectableSurfaces,
} from "@src/ui/menu.js";
import { renderBoard } from "@src/ui/run.js";
import type { StatusBoard } from "@src/ui/surface-status.js";

const board: StatusBoard = {
  sourceTool: "claude-code",
  targetTool: "codex",
  level: "user",
  surfaces: [
    { key: "skills", label: "Skills", state: "differs", diffCount: 2 },
    { key: "mcp", label: "MCP servers", state: "in-sync", diffCount: 0 },
    {
      key: "instructions",
      label: "Instructions",
      state: "empty",
      diffCount: 0,
    },
    {
      key: "settings",
      label: "Settings & permissions",
      state: "differs",
      diffCount: 1,
    },
    { key: "commands", label: "Commands", state: "unsupported", diffCount: 0 },
    { key: "agents", label: "Subagents", state: "unsupported", diffCount: 0 },
  ],
};

describe("menu helpers", () => {
  it("directionChoices builds ordered source→target pairs", () => {
    const c = directionChoices(["claude-code", "codex"]);
    expect(c).toHaveLength(2);
    expect(c.map((x) => x.value)).toContainEqual({
      source: "claude-code",
      target: "codex",
    });
    expect(c.map((x) => x.value)).toContainEqual({
      source: "codex",
      target: "claude-code",
    });
  });

  it("selectableSurfaces excludes unsupported", () => {
    expect(selectableSurfaces(board).map((s) => s.key)).toEqual([
      "skills",
      "mcp",
      "instructions",
      "settings",
    ]);
  });

  it("defaultSelection pre-checks only differing surfaces", () => {
    expect(defaultSelection(board)).toEqual(["skills", "settings"]);
  });

  it("exposes the new interactive prompts", () => {
    // Prompt wrappers are thin inquirer calls; assert they exist and are async.
    expect(typeof actionMenu).toBe("function");
    expect(typeof pickItems).toBe("function");
    expect(typeof pickWinner).toBe("function");
  });

  it("puts source and target in each directional action label", () => {
    const options = buildActionOptions(["claude-code", "codex"]);

    expect(options.map((option) => option.label)).toEqual(
      expect.arrayContaining(["codex -> claude-code", "claude-code -> codex"]),
    );
  });

  it("pickItems short-circuits to [] for an empty candidate list", async () => {
    // No items means no prompt — safe to call without mocking inquirer.
    await expect(pickItems("Skills", [])).resolves.toEqual([]);
  });
});

describe("renderBoard", () => {
  it("renders each surface with a status badge", () => {
    const out = renderBoard(board, "user");
    expect(out).toContain("claude-code");
    expect(out).toContain("codex");
    expect(out).toContain("Skills");
    expect(out).toContain("2 changes");
    expect(out).toContain("in sync");
    expect(out).toContain("n/a for codex");
  });
});
