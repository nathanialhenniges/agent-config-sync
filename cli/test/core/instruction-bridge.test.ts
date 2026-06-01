import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bridgeInstructions,
  isImportOnly,
  readInstructionContent,
  syncInstructionsInDir,
} from "@src/core/instruction-bridge.js";
import { isSymlink, resolveSymlink } from "@src/utils/file-ops.js";

const dir = "/proj";

describe("instruction-bridge", () => {
  beforeEach(() => {
    mockFs({ [dir]: {} });
  });

  afterEach(() => {
    mockFs.restore();
  });

  describe("isImportOnly", () => {
    it("recognizes a bare @AGENTS.md import", () => {
      expect(isImportOnly("@AGENTS.md\n", "AGENTS.md")).toBe(true);
      expect(isImportOnly("@./AGENTS.md", "AGENTS.md")).toBe(true);
      expect(isImportOnly("\n\n@AGENTS.md\n\n", "AGENTS.md")).toBe(true);
      expect(
        isImportOnly("<!-- managed by vsync -->\n@AGENTS.md\n", "AGENTS.md"),
      ).toBe(true);
    });

    it("rejects files with real content", () => {
      expect(isImportOnly("# My rules\n@AGENTS.md", "AGENTS.md")).toBe(false);
      expect(isImportOnly("Use tabs.", "AGENTS.md")).toBe(false);
      expect(isImportOnly("@OTHER.md", "AGENTS.md")).toBe(false);
    });
  });

  describe("readInstructionContent", () => {
    it("returns null when no instruction file exists", async () => {
      const result = await readInstructionContent({ dir });
      expect(result).toEqual({ content: null, from: null });
    });

    it("prefers AGENTS.md when present", async () => {
      mockFs({
        [dir]: {
          "AGENTS.md": "canonical content\n",
          "CLAUDE.md": "@AGENTS.md\n",
        },
      });
      const result = await readInstructionContent({ dir });
      expect(result.from).toBe("AGENTS.md");
      expect(result.content).toBe("canonical content\n");
    });

    it("migrates real CLAUDE.md content when AGENTS.md is absent", async () => {
      mockFs({ [dir]: { "CLAUDE.md": "# House rules\nBe concise.\n" } });
      const result = await readInstructionContent({ dir });
      expect(result.from).toBe("CLAUDE.md");
      expect(result.content).toBe("# House rules\nBe concise.\n");
    });

    it("yields no content for an import-only CLAUDE.md with missing target", async () => {
      mockFs({ [dir]: { "CLAUDE.md": "@AGENTS.md\n" } });
      const result = await readInstructionContent({ dir });
      expect(result).toEqual({ content: null, from: null });
    });
  });

  describe("bridgeInstructions (import strategy)", () => {
    it("greenfield: writes AGENTS.md and a CLAUDE.md @import", async () => {
      const result = await bridgeInstructions("Be terse.", { dir });

      expect(result.strategy).toBe("import");
      expect(result.written).toContain(`${dir}/AGENTS.md`);
      expect(result.written).toContain(`${dir}/CLAUDE.md`);

      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe("Be terse.\n");
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("@AGENTS.md\n");
    });

    it("is idempotent: a second run changes nothing", async () => {
      await bridgeInstructions("Be terse.", { dir });
      const second = await bridgeInstructions("Be terse.", { dir });

      expect(second.written).toEqual([]);
      expect(second.unchanged).toContain(`${dir}/AGENTS.md`);
      expect(second.unchanged).toContain(`${dir}/CLAUDE.md`);
    });

    it("replaces an import-only CLAUDE.md without warning", async () => {
      mockFs({ [dir]: { "CLAUDE.md": "@AGENTS.md\n" } });
      const result = await bridgeInstructions("new canonical", { dir });

      expect(result.warnings).toEqual([]);
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("@AGENTS.md\n");
      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe(
        "new canonical\n",
      );
    });

    it("refuses to clobber a CLAUDE.md with independent content", async () => {
      mockFs({ [dir]: { "CLAUDE.md": "# Important local rules\n" } });
      const result = await bridgeInstructions("different content", { dir });

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("independent content");
      // CLAUDE.md is preserved as-is
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe(
        "# Important local rules\n",
      );
      // but the canonical file is still written
      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe(
        "different content\n",
      );
    });
  });

  describe("bridgeInstructions (copy strategy)", () => {
    it("writes full content into both files", async () => {
      await bridgeInstructions("shared body", { dir, strategy: "copy" });
      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe("shared body\n");
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("shared body\n");
    });
  });

  describe("bridgeInstructions (symlink strategy)", () => {
    it("makes CLAUDE.md a symlink to the canonical file", async () => {
      const result = await bridgeInstructions("linked body", {
        dir,
        strategy: "symlink",
      });

      expect(result.written).toContain(`${dir}/CLAUDE.md`);
      expect(await isSymlink(`${dir}/CLAUDE.md`)).toBe(true);
      expect(await resolveSymlink(`${dir}/CLAUDE.md`)).toBe(`${dir}/AGENTS.md`);
    });
  });

  describe("syncInstructionsInDir", () => {
    it("returns null when there is nothing to sync", async () => {
      expect(await syncInstructionsInDir({ dir })).toBeNull();
    });

    it("bridges from an existing AGENTS.md", async () => {
      mockFs({ [dir]: { "AGENTS.md": "from agents\n" } });
      const result = await syncInstructionsInDir({ dir });

      expect(result).not.toBeNull();
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("@AGENTS.md\n");
    });

    it("migrates a legacy CLAUDE.md into the canonical AGENTS.md", async () => {
      mockFs({ [dir]: { "CLAUDE.md": "legacy rules\n" } });
      const result = await syncInstructionsInDir({ dir });

      expect(result).not.toBeNull();
      expect(await readFile(`${dir}/AGENTS.md`, "utf-8")).toBe(
        "legacy rules\n",
      );
      expect(await readFile(`${dir}/CLAUDE.md`, "utf-8")).toBe("@AGENTS.md\n");
    });
  });
});
