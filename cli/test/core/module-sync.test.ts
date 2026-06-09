import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import {
  resolveModuleDirs,
  syncModuleInstructions,
} from "@src/core/module-sync.js";

describe("module-sync", () => {
  afterEach(() => mockFs.restore());

  describe("resolveModuleDirs", () => {
    it("expands a trailing /* to immediate subdirectories", async () => {
      mockFs({
        "/repo": {
          packages: { a: {}, b: {}, ".hidden": {} },
          apps: { web: {} },
        },
      });
      const dirs = await resolveModuleDirs("/repo", ["packages/*", "apps/*"]);
      expect(dirs).toEqual([
        "/repo/apps/web",
        "/repo/packages/a",
        "/repo/packages/b",
      ]);
      // hidden dirs are skipped
      expect(dirs.some((d) => d.includes(".hidden"))).toBe(false);
    });

    it("accepts literal directories and skips missing ones", async () => {
      mockFs({ "/repo": { "module-x": {} } });
      const dirs = await resolveModuleDirs("/repo", ["module-x", "missing"]);
      expect(dirs).toEqual(["/repo/module-x"]);
    });
  });

  describe("syncModuleInstructions", () => {
    it("replicates the source instructions into each module dir", async () => {
      mockFs({
        "/repo": {
          "CLAUDE.md": "# Root rules\nBe concise.\n",
          packages: { a: {}, b: {} },
        },
      });
      const outcomes = await syncModuleInstructions({
        sourceTool: "claude-code",
        targetTools: ["gemini"],
        projectDir: "/repo",
        level: "project",
        modules: ["packages/*"],
      });

      expect(outcomes.length).toBeGreaterThan(0);
      // gemini writes GEMINI.md into each module
      const aGemini = await readFile("/repo/packages/a/GEMINI.md", "utf-8");
      expect(aGemini).toContain("Be concise.");
      const bGemini = await readFile("/repo/packages/b/GEMINI.md", "utf-8");
      expect(bGemini).toContain("Be concise.");
    });

    it("returns nothing when the source has no instructions", async () => {
      mockFs({ "/repo": { packages: { a: {} } } });
      const outcomes = await syncModuleInstructions({
        sourceTool: "claude-code",
        targetTools: ["gemini"],
        projectDir: "/repo",
        level: "project",
        modules: ["packages/*"],
      });
      expect(outcomes).toEqual([]);
    });
  });
});
