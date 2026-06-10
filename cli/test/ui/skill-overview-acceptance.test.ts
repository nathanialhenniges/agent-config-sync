import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectTools } from "@src/commands/init.js";
import { computeOverview, renderOverview } from "@src/ui/overview.js";

async function createSkill(root: string, name: string): Promise<string> {
  const skillDir = join(root, name);
  await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), `${name} instructions\n`);
  return skillDir;
}

describe("skill overview acceptance", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("reports complete available and managed user inventories", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(homeDir);
    const sharedRoot = join(homeDir, ".agents", "skills");
    const claudeRoot = join(homeDir, ".claude", "skills");
    await mkdir(claudeRoot, { recursive: true });

    const sharedNames = Array.from(
      { length: 17 },
      (_, index) => `shared-${index + 1}`,
    );
    for (const name of sharedNames) {
      const sharedSkill = await createSkill(sharedRoot, name);
      if (Number(name.split("-")[1]) <= 8) {
        await symlink(sharedSkill, join(claudeRoot, name), "dir");
      }
    }

    for (let index = 1; index <= 7; index += 1) {
      await createSkill(join(homeDir, ".codex", "skills"), `legacy-${index}`);
    }
    for (let index = 1; index <= 5; index += 1) {
      await createSkill(
        join(homeDir, ".codex", "skills", ".system"),
        `system-${index}`,
      );
    }

    const overview = await computeOverview({
      tools: ["claude-code", "codex"],
      projectDir: homeDir,
      level: "user",
    });
    const skills = overview.surfaces.find(
      (surface) => surface.key === "skills",
    )!;
    const claude = skills.perTool.find((cell) => cell.tool === "claude-code")!;
    const codex = skills.perTool.find((cell) => cell.tool === "codex")!;

    expect(claude).toMatchObject({
      count: 8,
      managedCount: 8,
      readOnlyCount: 0,
      legacyCount: 0,
    });
    expect(codex).toMatchObject({
      count: 29,
      managedCount: 24,
      readOnlyCount: 5,
      legacyCount: 7,
    });
    expect(skills.missingFrom!["claude-code"]).toHaveLength(16);
    expect(skills.missingFrom!.codex).toEqual([]);

    const rendered = renderOverview(overview);
    expect(rendered).toContain("claude-code 8");
    expect(rendered).toContain("codex 29 (24 managed, 5 read-only, 7 legacy)");
  });

  it("reports aliased Claude and Codex repository skills as 3/3 in sync", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(repoDir, homeDir);
    await mkdir(join(repoDir, ".git"));
    const claudeRoot = join(repoDir, ".claude", "skills");
    const codexRoot = join(repoDir, ".agents", "skills");
    await mkdir(codexRoot, { recursive: true });

    for (const name of ["bun-cpu-profile", "byethrow", "use-gunshi-cli"]) {
      const skillDir = await createSkill(claudeRoot, name);
      await symlink(skillDir, join(codexRoot, name), "dir");
    }
    const globalSkill = await createSkill(
      join(homeDir, ".agents", "skills"),
      "global-only",
    );
    await mkdir(join(homeDir, ".claude", "skills"), { recursive: true });
    await symlink(
      globalSkill,
      join(homeDir, ".claude", "skills", "global-only"),
      "dir",
    );

    const detected = await detectTools(repoDir);
    const overview = await computeOverview({
      tools: ["claude-code", "codex"],
      projectDir: repoDir,
      level: "project",
      homeDir,
    });
    const skills = overview.surfaces.find(
      (surface) => surface.key === "skills",
    )!;

    expect(detected).toEqual(expect.arrayContaining(["claude-code", "codex"]));
    expect(
      skills.perTool.map((cell) => [
        cell.tool,
        cell.count,
        cell.managedCount,
        cell.inheritedCount,
      ]),
    ).toEqual([
      ["claude-code", 3, 3, 1],
      ["codex", 3, 3, 1],
    ]);
    expect(skills.inSync).toBe(true);
    expect(renderOverview(overview)).toContain("1 inherited");
  });
});
