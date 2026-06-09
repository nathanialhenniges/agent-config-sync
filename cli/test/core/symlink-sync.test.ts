import mockFs from "mock-fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  setupSymlinkForSkills,
  shouldUseSymlinks,
  validateSymlinkSetup,
} from "@src/core/symlink-sync.js";
import type { AcsConfig } from "@src/types/config.js";

describe("Symlink Sync", () => {
  beforeEach(() => {
    mockFs({
      "/project/.claude/skills": {
        "skill1/SKILL.md": "# Skill 1",
        "skill2/SKILL.md": "# Skill 2",
      },
      "/project/.cursor/skills": {
        "old-skill/SKILL.md": "# Old Skill",
      },
      "/project/.opencode/skills": mockFs.symlink({
        path: "/project/.claude/skills",
      }),
      "/empty": {},
    });
  });

  afterEach(() => {
    mockFs.restore();
  });

  describe("shouldUseSymlinks", () => {
    it("should return true when use_symlinks_for_skills is enabled", () => {
      const config: AcsConfig = {
        version: "3.0.0",
        level: "project",
        source_tool: "claude-code",
        target_tools: ["cursor"],
        sync_config: { skills: true, mcp: true },
        use_symlinks_for_skills: true,
      };

      const result = shouldUseSymlinks(config);
      expect(result).toBe(true);
    });

    it("should return false when use_symlinks_for_skills is disabled", () => {
      const config: AcsConfig = {
        version: "3.0.0",
        level: "project",
        source_tool: "claude-code",
        target_tools: ["cursor"],
        sync_config: { skills: true, mcp: true },
        use_symlinks_for_skills: false,
      };

      const result = shouldUseSymlinks(config);
      expect(result).toBe(false);
    });

    it("should return false when use_symlinks_for_skills is undefined", () => {
      const config: AcsConfig = {
        version: "3.0.0",
        level: "project",
        source_tool: "claude-code",
        target_tools: ["cursor"],
        sync_config: { skills: true, mcp: true },
      };

      const result = shouldUseSymlinks(config);
      expect(result).toBe(false);
    });
  });

  describe("validateSymlinkSetup", () => {
    it("should validate that source directory exists", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
      );

      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it("should fail if source directory does not exist", async () => {
      const result = await validateSymlinkSetup(
        "/nonexistent/skills",
        "/project/.cursor/skills",
      );

      expect(result.valid).toBe(false);
      expect(result.errors).toContain("Source skills directory does not exist");
    });

    it("should detect circular symlinks", async () => {
      // Create circular symlink: A -> B, B -> A
      mockFs({
        "/project/.cursor/skills": mockFs.symlink({
          path: "/project/.opencode/skills",
        }),
        "/project/.opencode/skills": mockFs.symlink({
          path: "/project/.cursor/skills",
        }),
      });

      const result = await validateSymlinkSetup(
        "/project/.cursor/skills",
        "/project/.opencode/skills",
      );

      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("Circular symlink");
    });

    it("should allow same source and target (already symlinked)", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.opencode/skills",
      );

      expect(result.valid).toBe(true);
    });
  });

  describe("validateSymlinkSetup warnings", () => {
    it("returns no warnings for a healthy, git-tracked, same-volume target", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
        {
          // git-tracked target -> not ignored
          isGitIgnored: async () => false,
          // symlink capability available
          canSymlink: async () => true,
          // same volume
          isCrossDevice: async () => false,
        },
      );

      expect(result.valid).toBe(true);
      expect(result.warnings).toEqual([]);
    });

    it("warns when the target is on a different device/volume", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
        {
          isGitIgnored: async () => false,
          canSymlink: async () => true,
          isCrossDevice: async () => true,
        },
      );

      expect(result.valid).toBe(true);
      expect(result.warnings.some((w) => /device|volume/i.test(w))).toBe(true);
    });

    it("warns when the skills source dir is git-ignored/untracked", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
        {
          isGitIgnored: async (p) => p === "/project/.claude/skills",
          canSymlink: async () => true,
          isCrossDevice: async () => false,
        },
      );

      expect(result.valid).toBe(true);
      expect(
        result.warnings.some(
          (w) =>
            w.includes("/project/.claude/skills") && /ignore|track/i.test(w),
        ),
      ).toBe(true);
    });

    it("warns and recommends copy fallback when symlinks are unsupported", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
        {
          isGitIgnored: async () => false,
          isCrossDevice: async () => false,
          // simulate a platform that cannot create symlinks
          canSymlink: async () => false,
        },
      );

      // Must NOT throw, and must remain a valid (non-error) result.
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
      expect(
        result.warnings.some((w) => /symlink/i.test(w) && /copy/i.test(w)),
      ).toBe(true);
    });

    it("does not throw when the symlink-capability probe rejects (EPERM)", async () => {
      const result = await validateSymlinkSetup(
        "/project/.claude/skills",
        "/project/.cursor/skills",
        {
          isGitIgnored: async () => false,
          isCrossDevice: async () => false,
          canSymlink: async () => {
            const err = new Error("operation not permitted") as Error & {
              code: string;
            };
            err.code = "EPERM";
            throw err;
          },
        },
      );

      // A rejecting probe is swallowed -> no warning, no throw.
      expect(result.valid).toBe(true);
    });
  });

  describe("setupSymlinkForSkills", () => {
    it("should create symlink from target to source", async () => {
      await setupSymlinkForSkills(
        "/project/.claude/skills",
        "/empty/target-skills",
      );

      // Check if symlink was created
      const { isSymlink } = await import("@src/utils/file-ops.js");
      const isLink = await isSymlink("/empty/target-skills");
      expect(isLink).toBe(true);
    });

    // Note: Skipping test for removing existing directory due to mock-fs limitations
    // with recursive directory removal. This functionality is tested in integration tests
    // and works correctly with real filesystems.

    it("should skip if target is already a symlink to source", async () => {
      // opencode/skills already points to claude/skills
      await setupSymlinkForSkills(
        "/project/.claude/skills",
        "/project/.opencode/skills",
      );

      // Should still be a symlink
      const { isSymlink } = await import("@src/utils/file-ops.js");
      const isLink = await isSymlink("/project/.opencode/skills");
      expect(isLink).toBe(true);
    });

    it("should throw error if source does not exist", async () => {
      await expect(
        setupSymlinkForSkills("/nonexistent/skills", "/project/.cursor/skills"),
      ).rejects.toThrow();
    });

    it("should create parent directory if it does not exist", async () => {
      await setupSymlinkForSkills(
        "/project/.claude/skills",
        "/empty/nested/deep/skills",
      );

      const { isSymlink } = await import("@src/utils/file-ops.js");
      const isLink = await isSymlink("/empty/nested/deep/skills");
      expect(isLink).toBe(true);
    });
  });
});
