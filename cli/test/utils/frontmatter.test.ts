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

  // #9: opener fence present but no closing fence.
  it("salvages an opener-only fence without leaking the fence into the body", () => {
    const result = parseFrontmatter(`---
description: Quick review
argument-hint: [a] | [b]

Body content starts here
and continues`);

    expect(result.degraded).toBe(true);
    // The leading `---` and recovered metadata lines must NOT appear in body.
    expect(result.content).not.toContain("---");
    expect(result.content).not.toContain("description:");
    expect(result.content).toBe("Body content starts here\nand continues");
    expect(result.data.description).toBe("Quick review");
    expect(result.data["argument-hint"]).toBe("[a] | [b]");
  });

  it("stops opener-only salvage at the first non key:value line", () => {
    const result = parseFrontmatter(`---
description: Quick review
This is clearly body text, not a key.
more body`);

    expect(result.degraded).toBe(true);
    expect(result.data.description).toBe("Quick review");
    expect(result.content).toBe(
      "This is clearly body text, not a key.\nmore body",
    );
    expect(result.content).not.toContain("---");
  });

  // #10: UTF-8 BOM before the opening fence.
  it("strips a leading BOM so a well-formed file parses strictly", () => {
    const result = parseFrontmatter(`﻿---
description: Quick review
---
Body content`);

    expect(result.degraded).toBe(false);
    expect(result.data.description).toBe("Quick review");
    expect(result.content).toBe("Body content");
  });

  it("recovers metadata and a clean body from a BOM + malformed file", () => {
    const result = parseFrontmatter(`﻿---
allowed-tools: Read, Write
argument-hint: [version-type] | patch | minor
description: Prepare release
---
Release the package`);

    expect(result.degraded).toBe(true);
    expect(result.data.description).toBe("Prepare release");
    expect(result.data["argument-hint"]).toBe("[version-type] | patch | minor");
    expect(result.content).toBe("Release the package");
    expect(result.content).not.toContain("﻿");
    expect(result.content).not.toContain("---");
  });

  // #25: block-scalar indicator values should not be stored verbatim.
  it("does not store a lone block-scalar indicator as the value", () => {
    const result = parseFrontmatter(`---
argument-hint: [a] | [b]
description: |
  This is a block scalar
  spanning multiple lines
---
Body`);

    expect(result.degraded).toBe(true);
    // The bogus `|` value must not be stored.
    expect(result.data.description).not.toBe("|");
    // Either skipped or gathered — but never the literal indicator.
    if (result.data.description !== undefined) {
      expect(typeof result.data.description).toBe("string");
      expect(result.data.description).not.toBe("|");
    }
    expect(result.data["argument-hint"]).toBe("[a] | [b]");
  });

  // #26: a malformed file whose BODY legitimately contains a `---` line.
  it("preserves a body containing an inner --- line (not truncated)", () => {
    const result = parseFrontmatter(`---
argument-hint: [a] | [b]
description: Has divider in body
---
First paragraph.

---

Second paragraph after a horizontal rule.`);

    expect(result.degraded).toBe(true);
    expect(result.data.description).toBe("Has divider in body");
    expect(result.content).toBe(
      "First paragraph.\n\n---\n\nSecond paragraph after a horizontal rule.",
    );
  });
});
