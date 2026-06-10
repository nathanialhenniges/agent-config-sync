import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveInteractiveContext } from "@src/ui/run.js";

describe("interactive scope resolution", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  it("uses user scope when launched bare from HOME", () => {
    expect(
      resolveInteractiveContext({
        user: false,
        cwd: "/Users/example",
        home: "/Users/example",
      }),
    ).toEqual({
      level: "user",
      projectDir: "/Users/example",
      scopeLabel: "user",
    });
  });

  it("uses project scope inside a repository", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "acs-repo-"));
    tempDirs.push(repoDir);
    await mkdir(join(repoDir, ".git"));
    const nestedDir = join(repoDir, "packages", "app");
    await mkdir(nestedDir, { recursive: true });

    expect(
      resolveInteractiveContext({
        user: false,
        cwd: nestedDir,
        home: "/Users/example",
      }),
    ).toEqual({
      level: "project",
      projectDir: nestedDir,
      scopeLabel: "project",
    });
  });
});
