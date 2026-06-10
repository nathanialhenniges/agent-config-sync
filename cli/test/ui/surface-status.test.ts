import mockFs from "mock-fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeSurfaceStatus,
  type SurfaceKey,
  type SurfaceState,
} from "@src/ui/surface-status.js";

const dir = "/proj";

function state(
  board: Awaited<ReturnType<typeof computeSurfaceStatus>>,
  key: SurfaceKey,
): SurfaceState {
  return board.surfaces.find((s) => s.key === key)!.state;
}

const run = () =>
  computeSurfaceStatus({
    sourceTool: "claude-code",
    targetTool: "codex",
    projectDir: dir,
    level: "project",
  });

describe("computeSurfaceStatus (claude-code -> codex)", () => {
  afterEach(() => mockFs.restore());

  it("empty project: nothing to sync; codex-unsupported surfaces flagged", async () => {
    mockFs({ [dir]: { ".claude": {}, ".codex": {} } });
    const board = await run();

    expect(state(board, "skills")).toBe("empty");
    expect(state(board, "mcp")).toBe("empty");
    expect(state(board, "instructions")).toBe("empty");
    // both default to workspace-write posture => equal
    expect(state(board, "settings")).toBe("in-sync");
    // Codex has no commands/subagents
    expect(state(board, "commands")).toBe("unsupported");
    expect(state(board, "agents")).toBe("unsupported");

    // surfaces come back in display order
    expect(board.surfaces.map((s) => s.key)).toEqual([
      "skills",
      "mcp",
      "instructions",
      "settings",
      "commands",
      "agents",
    ]);
  });

  it("populated project: each shared surface reports differences", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          skills: { deploy: { "SKILL.md": "---\ndescription: x\n---\nbody" } },
          "settings.json": JSON.stringify({
            permissions: { deny: ["Bash", "Write", "Edit"] },
          }),
        },
        ".mcp.json": JSON.stringify({
          mcpServers: { github: { url: "https://api.githubcopilot.com/mcp/" } },
        }),
        "CLAUDE.md": "# House rules\nBe terse.\n",
        ".codex": {}, // codex has none of the above yet
      },
    });

    const board = await run();

    expect(state(board, "skills")).toBe("differs");
    expect(state(board, "mcp")).toBe("differs");
    expect(state(board, "instructions")).toBe("differs");
    expect(state(board, "settings")).toBe("differs"); // read-only vs workspace-write

    const skills = board.surfaces.find((s) => s.key === "skills")!;
    expect(skills.diffCount).toBe(1);
  });

  it("in-sync instructions when AGENTS.md matches the Claude source", async () => {
    mockFs({
      [dir]: {
        // At project scope both tools read the project-root AGENTS.md
        // (Claude via CLAUDE.md's @import), so once bridged they're in sync.
        "AGENTS.md": "shared rules\n",
        "CLAUDE.md": "@AGENTS.md\n",
        ".codex": {},
      },
    });
    const board = await run();
    expect(state(board, "instructions")).toBe("in-sync");
  });

  it("reports target-only managed skills as drift in safe mode", async () => {
    mockFs({
      [dir]: {
        ".claude": {},
        ".agents": {
          skills: { targetOnly: { "SKILL.md": "target instructions" } },
        },
      },
    });

    const board = await run();
    const skills = board.surfaces.find((surface) => surface.key === "skills")!;

    expect(skills.state).toBe("differs");
    expect(skills.diffCount).toBe(1);
  });
});
