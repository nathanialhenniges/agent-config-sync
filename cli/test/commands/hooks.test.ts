import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import {
  installHooks,
  uninstallHooks,
  createHooksCommand,
} from "@src/commands/hooks.js";

describe("hooks", () => {
  afterEach(() => mockFs.restore());

  describe("installHooks", () => {
    it("installs git hooks + a .gitignore block in a git repo", async () => {
      mockFs({ "/repo": { ".git": { hooks: {} } } });
      const result = await installHooks("/repo");

      expect(result.written).toContain(".git/hooks/post-merge");
      expect(result.written).toContain(".git/hooks/post-checkout");
      expect(result.written).toContain(".gitignore");

      const hook = await readFile("/repo/.git/hooks/post-merge", "utf-8");
      expect(hook).toContain("acs sync --yes");
      expect(hook).toContain("command -v acs"); // graceful skip
      expect(hook).toContain("# >>> acs managed >>>");

      const ignore = await readFile("/repo/.gitignore", "utf-8");
      expect(ignore).toContain(".acs-backup-*");
    });

    it("preserves an existing hook's content and is idempotent", async () => {
      mockFs({
        "/repo": {
          ".git": {
            hooks: { "post-merge": "#!/bin/sh\necho existing\n" },
          },
        },
      });
      await installHooks("/repo");
      await installHooks("/repo"); // run twice
      const hook = await readFile("/repo/.git/hooks/post-merge", "utf-8");
      expect(hook).toContain("echo existing"); // original preserved
      expect((hook.match(/# >>> acs managed >>>/g) ?? []).length).toBe(1);
    });

    it("skips git hooks gracefully when there is no .git", async () => {
      mockFs({ "/plain": {} });
      const result = await installHooks("/plain");
      expect(result.skipped.some((s) => s.includes(".git not found"))).toBe(
        true,
      );
      // .gitignore block is still written
      expect(result.written).toContain(".gitignore");
    });
  });

  describe("uninstallHooks", () => {
    it("removes the acs block but keeps the rest of the hook", async () => {
      mockFs({
        "/repo": {
          ".git": {
            hooks: { "post-merge": "#!/bin/sh\necho keep\n" },
          },
        },
      });
      await installHooks("/repo");
      await uninstallHooks("/repo");
      const hook = await readFile("/repo/.git/hooks/post-merge", "utf-8");
      expect(hook).toContain("echo keep");
      expect(hook).not.toContain("# >>> acs managed >>>");
    });
  });

  it("registers `hooks` with install/uninstall subcommands", () => {
    const cmd = createHooksCommand();
    expect(cmd.name()).toBe("hooks");
    const subs = cmd.commands.map((c) => c.name());
    expect(subs).toContain("install");
    expect(subs).toContain("uninstall");
  });
});
