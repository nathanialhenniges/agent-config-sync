import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeAdapter } from "@src/adapters/claude-code.js";

async function createSkill(root: string, name: string): Promise<void> {
  const skillDir = join(root, name);
  await mkdir(skillDir, { recursive: true });
  await writeFile(join(skillDir, "SKILL.md"), `${name} instructions\n`);
}

describe("Claude skill roots", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("shows personal skills in project inventory without syncing them into the project", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    tempDirs.push(homeDir, repoDir);
    await mkdir(join(repoDir, ".git"));
    await createSkill(join(homeDir, ".claude", "skills"), "personal-skill");
    await createSkill(join(repoDir, ".claude", "skills"), "project-skill");

    const adapter = new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir: repoDir,
      homeDir,
      level: "project",
    });

    const inventory = await adapter.discoverSkills();
    const managed = await adapter.readSkills();

    expect(
      inventory.effectiveCandidates.map((skill) => skill.name).sort(),
    ).toEqual(["personal-skill", "project-skill"]);
    expect(managed.map((skill) => skill.name)).toEqual(["project-skill"]);
  });

  it("discovers skills only from enabled plugins", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "acs-home-"));
    tempDirs.push(homeDir);
    const marketplace = join(
      homeDir,
      ".claude",
      "plugins",
      "marketplaces",
      "official",
    );
    await createSkill(
      join(marketplace, "plugins", "enabled-plugin", "skills"),
      "review",
    );
    await createSkill(
      join(marketplace, "plugins", "disabled-plugin", "skills"),
      "deploy",
    );
    await mkdir(join(homeDir, ".claude", "plugins"), { recursive: true });
    await writeFile(
      join(homeDir, ".claude", "plugins", "known_marketplaces.json"),
      JSON.stringify({
        official: { installLocation: marketplace },
      }),
    );
    await mkdir(join(homeDir, ".claude"), { recursive: true });
    await writeFile(
      join(homeDir, ".claude", "settings.json"),
      JSON.stringify({
        enabledPlugins: {
          "enabled-plugin@official": true,
          "disabled-plugin@official": false,
        },
      }),
    );

    const adapter = new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir: homeDir,
      homeDir,
      level: "user",
    });

    const inventory = await adapter.discoverSkills();

    expect(inventory.effectiveCandidates.map((skill) => skill.name)).toEqual([
      "enabled-plugin:review",
    ]);
    expect(inventory.managedCandidates).toEqual([]);
  });
});
