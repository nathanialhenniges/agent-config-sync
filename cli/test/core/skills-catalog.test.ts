import mockFs from "mock-fs";
import { describe, it, expect, afterEach } from "vitest";
import {
  bundled,
  loadCatalog,
  findSkill,
  suggestSkills,
  detectProjectTags,
} from "@src/core/skills-catalog.js";

describe("skills-catalog", () => {
  afterEach(() => mockFs.restore());

  it("ships a non-empty bundled starter catalog", () => {
    const c = bundled();
    expect(c.skills.length).toBeGreaterThan(0);
    expect(findSkill(c, "conventional-commits")).toBeDefined();
    expect(findSkill(c, "nope")).toBeUndefined();
  });

  it("suggests skills by tag intersection", () => {
    const c = bundled();
    const react = suggestSkills(c, ["react"]).map((s) => s.name);
    expect(react).toContain("react-best-practices");
    expect(react).not.toContain("rust-idioms");
  });

  describe("detectProjectTags", () => {
    it("detects node + react from package.json deps", async () => {
      mockFs({
        "/p": {
          "package.json": JSON.stringify({ dependencies: { react: "^18" } }),
        },
      });
      const tags = await detectProjectTags("/p");
      expect(tags).toEqual(
        expect.arrayContaining([
          "node",
          "javascript",
          "react",
          "frontend",
          "general",
        ]),
      );
    });

    it("detects rust + typescript from manifests", async () => {
      mockFs({ "/p": { "Cargo.toml": "[package]\n", "tsconfig.json": "{}" } });
      const tags = await detectProjectTags("/p");
      expect(tags).toContain("rust");
      expect(tags).toContain("typescript");
    });
  });

  describe("loadCatalog", () => {
    it("returns the bundled catalog when no source is given", async () => {
      const c = await loadCatalog();
      expect(c.skills.length).toBe(bundled().skills.length);
    });

    it("loads a local catalog file", async () => {
      mockFs({
        "/c.json": JSON.stringify({
          version: 1,
          skills: [{ name: "x", description: "d", tags: ["t"], content: "c" }],
        }),
      });
      const c = await loadCatalog("/c.json");
      expect(c.skills[0]!.name).toBe("x");
    });
  });
});
