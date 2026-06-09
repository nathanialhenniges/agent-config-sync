import { describe, it, expect } from "vitest";
import { parseFrontmatter } from "@src/utils/frontmatter.js";

describe("parseFrontmatter", () => {
  it("parses well-formed frontmatter strictly", () => {
    const result = parseFrontmatter(`---
description: Quick review
argument-hint: [optional message]
---
Body content`);

    expect(result.degraded).toBe(false);
    expect(result.data.description).toBe("Quick review");
    expect(result.content).toBe("Body content");
  });

  it("salvages malformed YAML instead of throwing (unquoted pipe)", () => {
    const result = parseFrontmatter(`---
allowed-tools: Read, Write, Edit, Bash
argument-hint: [version-type] | patch | minor | major | --pre-release
description: Prepare and validate release packages
---
Release the package`);

    expect(result.degraded).toBe(true);
    expect(result.content).toBe("Release the package");
    expect(result.data.description).toBe(
      "Prepare and validate release packages",
    );
    expect(result.data["argument-hint"]).toBe(
      "[version-type] | patch | minor | major | --pre-release",
    );
    expect(result.data["allowed-tools"]).toBe("Read, Write, Edit, Bash");
  });

  it("strips surrounding quotes when salvaging", () => {
    const result = parseFrontmatter(`---
argument-hint: "[a] | [b]"
broken: [x] | [y]
---
Body`);

    expect(result.degraded).toBe(true);
    expect(result.data["argument-hint"]).toBe("[a] | [b]");
  });

  it("treats content with no recognizable fence as pure body", () => {
    const result = parseFrontmatter("Just a plain command, no frontmatter");

    expect(result.degraded).toBe(false);
    expect(result.data).toEqual({});
    expect(result.content).toBe("Just a plain command, no frontmatter");
  });

  it("handles an empty string", () => {
    const result = parseFrontmatter("");
    expect(result.content).toBe("");
    expect(result.data).toEqual({});
  });
});
