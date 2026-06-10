import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexAdapter } from "@src/adapters/codex.js";
import type { Skill } from "@src/types/models.js";

async function createSkills(root: string, names: string[]): Promise<void> {
  await Promise.all(
    names.map(async (name) => {
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "SKILL.md"), `${name} instructions\n`);
    }),
  );
}

describe("Codex skill roots", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("separates the 29 available user skills from 24 managed skills", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(homeDir);

    await createSkills(
      join(homeDir, ".agents", "skills"),
      Array.from({ length: 17 }, (_, index) => `shared-${index + 1}`),
    );
    await createSkills(
      join(homeDir, ".codex", "skills"),
      Array.from({ length: 7 }, (_, index) => `legacy-${index + 1}`),
    );
    await createSkills(
      join(homeDir, ".codex", "skills", ".system"),
      Array.from({ length: 5 }, (_, index) => `system-${index + 1}`),
    );

    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: homeDir,
      level: "user",
    });

    const inventory = await adapter.discoverSkills();
    const managed = (await adapter.discoverSkills()).managedCandidates;

    expect(inventory.candidates).toHaveLength(29);
    expect(managed).toHaveLength(24);
    expect(
      inventory.candidates.filter(
        (candidate) => candidate.root.kind === "system",
      ),
    ).toHaveLength(5);
    expect(
      inventory.candidates.filter(
        (candidate) => candidate.root.kind === "legacy",
      ),
    ).toHaveLength(7);
  });

  it("discovers repository skills from cwd through the repository root", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    tempDirs.push(repoDir);
    const appDir = join(repoDir, "packages", "app");

    await mkdir(join(repoDir, ".git"), { recursive: true });
    await createSkills(join(repoDir, ".agents", "skills"), ["root-skill"]);
    await createSkills(join(appDir, ".agents", "skills"), ["app-skill"]);

    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: appDir,
      level: "project",
    });

    const managed = await adapter.readSkills();

    expect(managed.map((skill) => skill.name).sort()).toEqual([
      "app-skill",
      "root-skill",
    ]);
  });

  it("preserves aliased placements but exposes one managed logical skill", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(homeDir);
    const sharedSkill = join(homeDir, ".agents", "skills", "shared-skill");
    await createSkills(join(homeDir, ".agents", "skills"), ["shared-skill"]);
    const legacyRoot = join(homeDir, ".codex", "skills");
    await mkdir(legacyRoot, { recursive: true });
    await symlink(sharedSkill, join(legacyRoot, "shared-skill"), "dir");

    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: homeDir,
      level: "user",
    });

    const inventory = await adapter.discoverSkills();
    const managed = await adapter.readSkills();

    expect(inventory.candidates).toHaveLength(2);
    expect(inventory.aliases).toEqual([
      {
        name: "shared-skill",
        candidateRefs: [
          "codex:user:shared:shared-skill",
          "codex:user:legacy:shared-skill",
        ],
      },
    ]);
    expect(inventory.shadowed).toEqual([
      {
        name: "shared-skill",
        effectiveRef: "codex:user:shared:shared-skill",
        candidateRefs: ["codex:user:legacy:shared-skill"],
      },
    ]);
    expect(managed.map((skill) => skill.name)).toEqual(["shared-skill"]);
  });

  it("shows inherited user skills in project inventory without syncing them into the project", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    tempDirs.push(homeDir, repoDir);
    await mkdir(join(repoDir, ".git"));
    await createSkills(join(homeDir, ".agents", "skills"), ["user-skill"]);
    await createSkills(join(repoDir, ".agents", "skills"), ["project-skill"]);

    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: repoDir,
      homeDir,
      level: "project",
    });

    const inventory = await adapter.discoverSkills();
    const managed = await adapter.readSkills();

    expect(
      inventory.effectiveCandidates.map((skill) => skill.name).sort(),
    ).toEqual(["project-skill", "user-skill"]);
    expect(managed.map((skill) => skill.name)).toEqual(["project-skill"]);
  });

  it("writes new Codex skills to the canonical .agents root", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    tempDirs.push(repoDir);
    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: repoDir,
      level: "project",
    });
    const skill: Skill = {
      name: "new-skill",
      content: "New instructions",
      hash: "hash",
    };

    await adapter.writeSkills([skill]);

    const managed = (await adapter.discoverSkills()).managedCandidates;
    expect(managed.map((item) => item.name)).toEqual(["new-skill"]);
    expect(managed[0]!.origin.entryPath).toBe(
      join(repoDir, ".agents", "skills", "new-skill"),
    );
  });

  it("keeps disabled Codex skills in inventory but excludes them from effective use", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(homeDir);
    const disabledDir = join(homeDir, ".agents", "skills", "disabled-skill");
    await createSkills(join(homeDir, ".agents", "skills"), [
      "enabled-skill",
      "disabled-skill",
    ]);
    await mkdir(join(homeDir, ".codex"), { recursive: true });
    await writeFile(
      join(homeDir, ".codex", "config.toml"),
      `[[skills.config]]
path = "${join(disabledDir, "SKILL.md")}"
enabled = false
`,
    );

    const adapter = new CodexAdapter({
      tool: "codex",
      baseDir: homeDir,
      level: "user",
    });

    const inventory = await adapter.discoverSkills();

    expect(inventory.candidates.map((skill) => skill.name).sort()).toEqual([
      "disabled-skill",
      "enabled-skill",
    ]);
    expect(inventory.effectiveCandidates.map((skill) => skill.name)).toEqual([
      "enabled-skill",
    ]);
    expect(
      inventory.candidates.find((skill) => skill.name === "disabled-skill"),
    ).toMatchObject({
      enabled: false,
      origin: { entryPath: disabledDir },
    });
  });
});
