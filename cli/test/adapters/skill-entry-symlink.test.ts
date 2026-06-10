import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeAdapter } from "@src/adapters/claude-code.js";

describe("skill entry symlinks", () => {
  const tempDirs: string[] = [];
  const adapterFor = (projectDir: string) =>
    new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir: projectDir,
      homeDir: join(projectDir, "isolated-home"),
      level: "project",
    });

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("discovers a skill whose directory is a symlink", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    const sharedDir = await mkdtemp(join(tmpdir(), "acs-shared-skill-"));
    tempDirs.push(projectDir, sharedDir);

    await mkdir(join(projectDir, ".claude", "skills"), { recursive: true });
    await writeFile(
      join(sharedDir, "SKILL.md"),
      "---\ndescription: Shared skill\n---\nShared instructions\n",
      "utf-8",
    );
    await symlink(
      sharedDir,
      join(projectDir, ".claude", "skills", "shared-skill"),
      "dir",
    );

    const adapter = adapterFor(projectDir);

    const skills = await adapter.readSkills();

    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      name: "shared-skill",
      description: "Shared skill",
    });
    expect(skills[0]!.content.trim()).toBe("Shared instructions");
  });

  it("silently skips a directory with no SKILL.md (not a skill)", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    tempDirs.push(projectDir);
    const skillsDir = join(projectDir, ".claude", "skills");
    await mkdir(join(skillsDir, "real-skill"), { recursive: true });
    await writeFile(
      join(skillsDir, "real-skill", "SKILL.md"),
      "Real\n",
      "utf-8",
    );
    // A stray directory with no SKILL.md — simply not a skill.
    await mkdir(join(skillsDir, "not-a-skill"), { recursive: true });
    await writeFile(
      join(skillsDir, "not-a-skill", "README.md"),
      "x\n",
      "utf-8",
    );

    const adapter = adapterFor(projectDir);
    const inventory = await adapter.discoverSkills();

    expect(inventory.candidates.map((c) => c.name)).toEqual(["real-skill"]);
    // The stray directory must NOT produce a warning diagnostic.
    expect(
      inventory.diagnostics.some((d) => d.path.includes("not-a-skill")),
    ).toBe(false);
  });

  it("preserves the canonical origin of a symlinked skill", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    const sharedDir = await mkdtemp(join(tmpdir(), "acs-shared-skill-"));
    tempDirs.push(projectDir, sharedDir);

    await mkdir(join(projectDir, ".claude", "skills"), { recursive: true });
    await writeFile(join(sharedDir, "SKILL.md"), "Shared instructions\n");
    const entryPath = join(projectDir, ".claude", "skills", "shared-skill");
    await symlink(sharedDir, entryPath, "dir");

    const adapter = adapterFor(projectDir);

    const inventory = await adapter.discoverSkills();

    expect(inventory.candidates).toHaveLength(1);
    expect(inventory.candidates[0]!.origin).toEqual({
      rootId: "claude-code:project:native:0",
      entryPath,
      realPath: await realpath(sharedDir),
      isSymlink: true,
    });
  });

  it("reports a broken skill symlink without failing discovery", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    tempDirs.push(projectDir);

    const skillsDir = join(projectDir, ".claude", "skills");
    await mkdir(skillsDir, { recursive: true });
    const entryPath = join(skillsDir, "missing-skill");
    await symlink(join(projectDir, "does-not-exist"), entryPath, "dir");

    const adapter = adapterFor(projectDir);

    const inventory = await adapter.discoverSkills();

    expect(inventory.candidates).toEqual([]);
    expect(inventory.diagnostics).toEqual([
      {
        level: "warning",
        code: "broken-symlink",
        path: entryPath,
        message: `Broken skill symlink: ${entryPath}`,
      },
    ]);
  });

  it("reports a circular skill symlink without aborting other entries", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    tempDirs.push(projectDir);

    const skillsDir = join(projectDir, ".claude", "skills");
    await mkdir(join(skillsDir, "healthy"), { recursive: true });
    await writeFile(join(skillsDir, "healthy", "SKILL.md"), "Healthy\n");
    const loopPath = join(skillsDir, "loop");
    await symlink(loopPath, loopPath, "dir");

    const adapter = adapterFor(projectDir);
    const inventory = await adapter.discoverSkills();

    expect(inventory.managedCandidates.map((skill) => skill.name)).toEqual([
      "healthy",
    ]);
    expect(inventory.diagnostics).toContainEqual({
      level: "warning",
      code: "symlink-cycle",
      path: loopPath,
      message: `Circular skill symlink: ${loopPath}`,
    });
  });

  it("discovers skills when the configured root is itself a symlink", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    const physicalRoot = await mkdtemp(join(tmpdir(), "acs-skills-root-"));
    tempDirs.push(projectDir, physicalRoot);

    await mkdir(join(projectDir, ".claude"), { recursive: true });
    await mkdir(join(physicalRoot, "deploy"), { recursive: true });
    await writeFile(join(physicalRoot, "deploy", "SKILL.md"), "Deploy\n");
    await symlink(physicalRoot, join(projectDir, ".claude", "skills"), "dir");

    const adapter = adapterFor(projectDir);
    const inventory = await adapter.discoverSkills();

    expect(inventory.managedCandidates).toHaveLength(1);
    expect(inventory.managedCandidates[0]).toMatchObject({
      name: "deploy",
      origin: {
        entryPath: join(projectDir, ".claude", "skills", "deploy"),
        realPath: await realpath(join(physicalRoot, "deploy")),
      },
    });
  });

  it("does not read support files that escape the skill directory", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "acs-project-"));
    tempDirs.push(projectDir);

    const skillDir = join(projectDir, ".claude", "skills", "bounded-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, "SKILL.md"), "Bounded instructions\n");
    const outsideFile = join(projectDir, "outside-secret.txt");
    await writeFile(outsideFile, "must not be imported\n");
    const linkedFile = join(skillDir, "secret.txt");
    await symlink(outsideFile, linkedFile, "file");

    const adapter = adapterFor(projectDir);

    const inventory = await adapter.discoverSkills();

    expect(inventory.candidates[0]!.supportFiles).toBeUndefined();
    expect(inventory.diagnostics).toContainEqual({
      level: "warning",
      code: "support-file-outside-root",
      path: linkedFile,
      message: `Skipped support file outside skill directory: ${linkedFile}`,
    });
  });
});
