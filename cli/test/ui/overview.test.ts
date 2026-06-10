import mockFs from "mock-fs";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolName } from "@src/types/config.js";
import {
  computeOverview,
  renderOverview,
  type Overview,
} from "@src/ui/overview.js";
import type { SurfaceKey } from "@src/ui/surface-status.js";

const dir = "/proj";

function surface(o: Overview, key: SurfaceKey) {
  return o.surfaces.find((s) => s.key === key)!;
}

function cell(o: Overview, key: SurfaceKey, tool: ToolName) {
  return surface(o, key).perTool.find((c) => c.tool === tool)!;
}

const run = (tools: ToolName[]) =>
  computeOverview({ tools, projectDir: dir, level: "project" });

describe("computeOverview (claude-code + codex)", () => {
  afterEach(() => mockFs.restore());

  it("returns surfaces in display order", async () => {
    mockFs({ [dir]: { ".claude": {}, ".codex": {} } });
    const o = await run(["claude-code", "codex"]);
    expect(o.surfaces.map((s) => s.key)).toEqual([
      "skills",
      "mcp",
      "instructions",
      "settings",
      "commands",
      "agents",
    ]);
    expect(o.tools).toEqual(["claude-code", "codex"]);
  });

  it("empty project: every supported surface is in sync", async () => {
    mockFs({ [dir]: { ".claude": {}, ".codex": {} } });
    const o = await run(["claude-code", "codex"]);

    expect(surface(o, "skills").inSync).toBe(true);
    expect(surface(o, "mcp").inSync).toBe(true);
    expect(surface(o, "instructions").inSync).toBe(true);
    // both default to workspace-write posture => equal
    expect(surface(o, "settings").inSync).toBe(true);

    // no mismatches recorded
    for (const s of o.surfaces) {
      expect(Object.keys(s.onlyIn)).toHaveLength(0);
    }
  });

  it("detects in-sync skills when both tools share the identical set", async () => {
    const skill = { deploy: { "SKILL.md": "---\ndescription: x\n---\nbody" } };
    mockFs({
      [dir]: {
        ".claude": { skills: { ...skill } },
        ".codex": { skills: { ...skill } },
      },
    });
    const o = await run(["claude-code", "codex"]);
    const skills = surface(o, "skills");

    expect(skills.inSync).toBe(true);
    expect(cell(o, "skills", "claude-code").items).toEqual(["deploy"]);
    expect(cell(o, "skills", "codex").items).toEqual(["deploy"]);
    expect(cell(o, "skills", "codex").count).toBe(1);
    expect(skills.onlyIn).toEqual({});
  });

  it("itemizes mismatches with onlyIn populated per tool", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          skills: {
            shared: { "SKILL.md": "x" },
            "grill-me": { "SKILL.md": "y" },
            tdd: { "SKILL.md": "z" },
          },
        },
        ".codex": {
          skills: {
            shared: { "SKILL.md": "x" },
            verify: { "SKILL.md": "v" },
          },
        },
      },
    });
    const o = await run(["claude-code", "codex"]);
    const skills = surface(o, "skills");

    expect(skills.inSync).toBe(false);
    // claude has grill-me + tdd that codex lacks (sorted)
    expect(skills.onlyIn["claude-code"]).toEqual(["grill-me", "tdd"]);
    // codex has verify that claude lacks
    expect(skills.onlyIn["codex"]).toEqual(["verify"]);
    expect(cell(o, "skills", "claude-code").count).toBe(3);
    expect(cell(o, "skills", "codex").count).toBe(2);
  });

  it("marks codex commands/subagents as unsupported", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          commands: { "do-task.md": "run a task" },
          agents: { "reviewer.md": "reviews code" },
        },
        ".codex": {},
      },
    });
    const o = await run(["claude-code", "codex"]);

    expect(cell(o, "commands", "codex").supported).toBe(false);
    expect(cell(o, "commands", "codex").count).toBe(0);
    expect(cell(o, "agents", "codex").supported).toBe(false);
    expect(cell(o, "agents", "claude-code").supported).toBe(true);

    // unsupported tools are excluded from the agreement check: only the
    // supported tool (claude-code) is considered, so it is "in sync" alone.
    expect(surface(o, "commands").inSync).toBe(true);
    expect(surface(o, "agents").inSync).toBe(true);
  });

  it("flags differing instructions and records the divergence", async () => {
    mockFs({
      [dir]: {
        // Claude reads its standalone CLAUDE.md; Codex (root AGENTS.md) has
        // nothing, so the supported tools disagree.
        "CLAUDE.md": "# Claude house rules\nBe terse.\n",
        ".claude": {},
        ".codex": {},
      },
    });
    const o = await run(["claude-code", "codex"]);
    const instr = surface(o, "instructions");

    expect(instr.inSync).toBe(false);
    expect(cell(o, "instructions", "claude-code").supported).toBe(true);
    expect(cell(o, "instructions", "claude-code").count).toBe(1);
    expect(cell(o, "instructions", "codex").count).toBe(0);
    // the divergent tool (codex, empty) is recorded
    expect(Object.keys(instr.onlyIn).length).toBeGreaterThan(0);
  });

  it("in-sync instructions when both tools resolve the same content", async () => {
    mockFs({
      [dir]: {
        // At project scope both tools read the project-root AGENTS.md
        // (Claude via canonical-first resolution), so they're in sync.
        "AGENTS.md": "shared rules\n",
        "CLAUDE.md": "@AGENTS.md\n",
        ".claude": {},
        ".codex": {},
      },
    });
    const o = await run(["claude-code", "codex"]);
    expect(surface(o, "instructions").inSync).toBe(true);
  });

  it("detects differing settings (read-only vs workspace-write)", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          "settings.json": JSON.stringify({
            permissions: { deny: ["Bash", "Write", "Edit"] },
          }),
        },
        ".codex": {}, // codex defaults to workspace-write
      },
    });
    const o = await run(["claude-code", "codex"]);
    const settings = surface(o, "settings");

    expect(settings.inSync).toBe(false);
    expect(cell(o, "settings", "claude-code").supported).toBe(true);
    expect(cell(o, "settings", "codex").supported).toBe(true);
    expect(Object.keys(settings.onlyIn).length).toBeGreaterThan(0);
  });
});

describe("computeOverview with an instructions-unsupported tool", () => {
  afterEach(() => mockFs.restore());

  it("treats cursor as unsupported for instructions/settings", async () => {
    mockFs({
      [dir]: {
        "CLAUDE.md": "rules\n",
        ".claude": {},
        ".cursor": {},
      },
    });
    const o = await run(["claude-code", "cursor"]);

    expect(cell(o, "instructions", "cursor").supported).toBe(false);
    expect(cell(o, "settings", "cursor").supported).toBe(false);
    // cursor DOES support skills/mcp/commands/agents (BaseAdapter defaults)
    expect(cell(o, "skills", "cursor").supported).toBe(true);
    expect(cell(o, "commands", "cursor").supported).toBe(true);
    expect(cell(o, "agents", "cursor").supported).toBe(true);

    // only claude-code is a supported instructions tool, so it is in sync alone
    expect(surface(o, "instructions").inSync).toBe(true);
    expect(surface(o, "settings").inSync).toBe(true);
  });
});

describe("renderOverview", () => {
  afterEach(() => mockFs.restore());

  it("renders the header card + a block per surface", async () => {
    mockFs({ [dir]: { ".claude": {}, ".codex": {} } });
    const o = await run(["claude-code", "codex"]);
    const text = renderOverview(o);

    // header card with the tool set
    expect(text).toContain("acs");
    expect(text).toContain("claude-code");
    expect(text).toContain("codex");
    // one block per surface label
    expect(text).toContain("Skills");
    expect(text).toContain("MCP servers");
    expect(text).toContain("Settings & permissions");
    expect(text).toContain("Subagents");
  });

  it("prints directional missing items under an out-of-sync surface", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          skills: { tdd: { "SKILL.md": "z" }, "grill-me": { "SKILL.md": "y" } },
        },
        ".codex": {
          skills: { linear: { "SKILL.md": "l" }, notion: { "SKILL.md": "n" } },
        },
      },
    });
    const o = await run(["claude-code", "codex"]);
    const text = renderOverview(o);

    expect(text).toContain("missing from claude-code");
    expect(text).toContain("linear, notion");
    expect(text).toContain("missing from codex");
    expect(text).toContain("grill-me, tdd");
  });

  it("labels a skill shared by two tools as missing from the third", async () => {
    mockFs({
      [dir]: {
        ".claude": { skills: { shared: { "SKILL.md": "same" } } },
        ".codex": { skills: { shared: { "SKILL.md": "same" } } },
        ".cursor": { skills: {} },
      },
    });

    const o = await run(["claude-code", "codex", "cursor"]);
    const text = renderOverview(o);

    expect(text).toContain("missing from cursor: shared");
    expect(text).not.toContain("only in claude-code: shared");
    expect(text).not.toContain("only in codex: shared");
  });

  it("reports same-named skills with different content", async () => {
    mockFs({
      [dir]: {
        ".claude": { skills: { deploy: { "SKILL.md": "claude version" } } },
        ".codex": { skills: { deploy: { "SKILL.md": "codex version" } } },
      },
    });

    const o = await run(["claude-code", "codex"]);
    const skills = surface(o, "skills");
    const text = renderOverview(o);

    expect(skills.inSync).toBe(false);
    expect(skills.contentDiffers).toEqual(["deploy"]);
    expect(text).toContain("content differs: deploy");
  });
});
