import mockFs from "mock-fs";
import { afterEach, describe, expect, it } from "vitest";
import { prepareDirectional } from "@src/core/sync-runner.js";
import {
  buildPreview,
  renderDiff,
  renderPreview,
  type SurfacePreview,
} from "@src/ui/preview.js";
import type { SurfaceKey } from "@src/ui/surface-status.js";

const dir = "/proj";

const build = (surfaces: SurfaceKey[]) =>
  buildPreview({
    sourceTool: "claude-code",
    targetTool: "codex",
    projectDir: dir,
    level: "project",
    surfaces,
  });

const find = (ps: SurfacePreview[], k: SurfaceKey) =>
  ps.find((p) => p.key === k)!;

describe("renderDiff", () => {
  it("collapses unchanged runs and marks +/-", () => {
    const lines = renderDiff("a\nb\n", "a\nc\n");
    expect(lines.some((l) => l.kind === "remove" && l.text === "b")).toBe(true);
    expect(lines.some((l) => l.kind === "add" && l.text === "c")).toBe(true);
    expect(lines.some((l) => l.kind === "context")).toBe(true);
  });
});

describe("buildPreview (claude-code -> codex)", () => {
  afterEach(() => mockFs.restore());

  it("collections: lists a new skill as an addition", async () => {
    mockFs({
      [dir]: {
        ".claude": { skills: { deploy: { "SKILL.md": "body" } } },
        ".codex": {},
      },
    });
    const skills = find(await build(["skills"]), "skills");
    expect(skills.empty).toBe(false);
    expect(skills.lines).toContainEqual(
      expect.objectContaining({
        kind: "add",
        text: "deploy",
        sourcePath: `${dir}/.claude/skills/deploy`,
        destinationPath: `${dir}/.agents/skills/deploy`,
      }),
    );
  });

  it("collections: previews only the selected skills", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          skills: {
            deploy: { "SKILL.md": "body" },
            release: { "SKILL.md": "body" },
          },
        },
        ".codex": {},
      },
    });

    const skills = find(
      await buildPreview({
        sourceTool: "claude-code",
        targetTool: "codex",
        projectDir: dir,
        level: "project",
        surfaces: ["skills"],
        selection: { skills: ["deploy"] },
      }),
      "skills",
    );

    expect(skills.lines).toHaveLength(1);
    expect(skills.lines[0]).toMatchObject({ kind: "add", text: "deploy" });
  });

  it("renders the exact prepared plan that execution will consume", async () => {
    mockFs({
      [dir]: {
        ".claude": { skills: { deploy: { "SKILL.md": "body" } } },
        ".codex": {},
      },
    });
    const prepared = await prepareDirectional({
      source: "claude-code",
      target: "codex",
      projectDir: dir,
      level: "project",
      surfaces: ["skills"],
    });

    const skills = find(
      await buildPreview({
        sourceTool: "claude-code",
        targetTool: "codex",
        projectDir: dir,
        level: "project",
        surfaces: ["skills"],
        prepared,
      }),
      "skills",
    );

    expect(skills.lines[0]).toMatchObject({
      text: "deploy",
      sourceRef: "claude-code:project:native:0:deploy",
      destinationRootId: "codex:project:shared:0",
    });
  });

  it("instructions: shows the content that would be written", async () => {
    mockFs({ [dir]: { "CLAUDE.md": "house rules\n", ".codex": {} } });
    const instr = find(await build(["instructions"]), "instructions");
    expect(instr.empty).toBe(false);
    expect(instr.lines).toContainEqual({ kind: "add", text: "house rules" });
  });

  it("settings: shows posture/web changes and lossy warnings", async () => {
    mockFs({
      [dir]: {
        ".claude": {
          "settings.json": JSON.stringify({
            permissions: {
              allow: ["WebSearch", "Bash(npm:*)"],
              deny: ["Bash", "Write", "Edit"],
            },
          }),
        },
        ".codex": {},
      },
    });
    const settings = find(await build(["settings"]), "settings");
    expect(settings.empty).toBe(false);
    const text = settings.lines.map((l) => l.text).join(" | ");
    expect(text).toContain("capability: workspace-write → read-only");
    expect(text).toContain("web search: off → on");
    expect(settings.lines.some((l) => l.kind === "warn")).toBe(true);
  });

  it("renderPreview shows '✓ in sync' for empty surfaces", async () => {
    mockFs({ [dir]: { ".claude": {}, ".codex": {} } });
    const out = renderPreview(await build(["skills"]));
    expect(out).toContain("Skills");
    expect(out).toContain("in sync");
  });
});
