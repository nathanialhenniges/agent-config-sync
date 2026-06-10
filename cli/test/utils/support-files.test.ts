import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeSupportFiles } from "@src/utils/support-files.js";

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

describe("writeSupportFiles containment", () => {
  let root: string;
  let parent: string;

  beforeEach(async () => {
    parent = await mkdtemp(join(tmpdir(), "acs-sf-"));
    root = join(parent, "skill");
  });

  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });

  it("writes in-root support files", async () => {
    await writeSupportFiles(root, { "nested/ok.txt": "hi" });
    expect(await readFile(join(root, "nested", "ok.txt"), "utf-8")).toBe("hi");
  });

  it("does NOT write a key that escapes the skill directory", async () => {
    // `../escape.txt` would land in `parent` (just outside `root`); the guard
    // must skip it. (Kept inside the cleaned temp tree so the test never writes
    // outside its sandbox, even on a regression.)
    await writeSupportFiles(root, {
      "ok.txt": "good",
      "../escape.txt": "evil",
    });
    expect(await readFile(join(root, "ok.txt"), "utf-8")).toBe("good");
    expect(await exists(join(parent, "escape.txt"))).toBe(false);
  });

  it("is a no-op when given no support files", async () => {
    await expect(writeSupportFiles(root)).resolves.toBeUndefined();
  });
});
