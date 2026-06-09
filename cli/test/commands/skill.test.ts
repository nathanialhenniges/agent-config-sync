import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import { installSkill, createSkillCommand } from "@src/commands/skill.js";

const config = JSON.stringify({
  version: "1.0",
  level: "project",
  source_tool: "claude-code",
  target_tools: ["cursor"],
  sync_config: { skills: true, mcp: false },
});

describe("skill", () => {
  afterEach(() => mockFs.restore());

  it("installs a catalog skill into the source tool's skills dir", async () => {
    mockFs({ "/proj": { ".acs.json": config } });
    const res = await installSkill("conventional-commits", "/proj");
    expect(res.ok).toBe(true);
    expect(res.tool).toBe("claude-code");
    const md = await readFile(
      "/proj/.claude/skills/conventional-commits/SKILL.md",
      "utf-8",
    );
    expect(md).toContain("Conventional Commits");
  });

  it("fails for an unknown skill", async () => {
    mockFs({ "/proj": { ".acs.json": config } });
    const res = await installSkill("does-not-exist", "/proj");
    expect(res.ok).toBe(false);
    expect(res.message).toContain("not found");
  });

  it("fails gracefully when there is no .acs.json", async () => {
    mockFs({ "/empty": {} });
    const res = await installSkill("conventional-commits", "/empty");
    expect(res.ok).toBe(false);
    expect(res.message).toContain("acs init");
  });

  it("registers list/suggest/install subcommands", () => {
    const cmd = createSkillCommand();
    expect(cmd.name()).toBe("skill");
    const subs = cmd.commands.map((c) => c.name());
    expect(subs).toContain("list");
    expect(subs).toContain("suggest");
    expect(subs).toContain("install");
  });
});
