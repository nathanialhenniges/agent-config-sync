/**
 * Resilient frontmatter parsing.
 *
 * gray-matter (via js-yaml) throws on malformed YAML — e.g. an unquoted
 * `argument-hint: [version] | [entry-type]`, where the `[...]` flow sequence is
 * followed by more text. Letting that throw made callers silently DROP the
 * whole skill/agent/command. That is the wrong trade-off: the markdown body is
 * the payload, and losing an entire command over one unquoted metadata hint is
 * far worse than losing that hint.
 *
 * This helper never throws. On strict-parse failure it salvages the body and
 * recovers simple `key: value` frontmatter lines as raw strings, flagging the
 * result as `degraded` so callers can warn without dropping anything.
 */

import matter from "gray-matter";

export interface ParsedFrontmatter {
  /** Frontmatter key/value pairs (raw strings when salvaged). */
  data: Record<string, unknown>;
  /** Markdown body (everything after the frontmatter fence). */
  content: string;
  /** True when strict YAML parsing failed and values were salvaged best-effort. */
  degraded: boolean;
}

/** Matches a leading `---\n ... \n---` frontmatter fence. */
const FRONTMATTER_FENCE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Matches just the opening fence line (`---`), with or without a closer. */
const OPENING_FENCE = /^---\r?\n/;

/** A single top-level `key: value` line (skips list items, nesting, blanks). */
const SIMPLE_KV = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/;

/**
 * A lone YAML block-scalar indicator (`|`, `>`, plus chomping/indentation
 * modifiers like `|-`, `>+`, `|2`). When SIMPLE_KV captures one of these as the
 * value, the real value lives in the following indented lines — storing the
 * bare indicator would be a bogus value, so we skip it.
 */
const BLOCK_SCALAR_INDICATOR = /^[|>][+-]?\d*$/;

export function parseFrontmatter(raw: string): ParsedFrontmatter {
  // Strip a leading UTF-8 BOM before anything else; an anchored `^---` regex
  // (and our salvage scanner) would otherwise fail to see the fence. This
  // mirrors gray-matter's own BOM handling on the strict path.
  raw = raw.replace(/^﻿/, "");

  try {
    const parsed = matter(raw);
    return {
      data: parsed.data as Record<string, unknown>,
      content: parsed.content,
      degraded: false,
    };
  } catch {
    return salvageFrontmatter(raw);
  }
}

function salvageFrontmatter(raw: string): ParsedFrontmatter {
  const match = FRONTMATTER_FENCE.exec(raw);
  if (match && match[1] !== undefined) {
    // Properly fenced (open + close): recover from the captured block, and
    // keep the remainder (which may legitimately contain inner `---` lines)
    // verbatim as the body.
    return {
      data: recoverKeyValues(match[1].split(/\r?\n/)),
      content: raw.slice(match[0].length),
      degraded: true,
    };
  }

  const opener = OPENING_FENCE.exec(raw);
  if (opener) {
    // Opener present but NO closing fence (#9). Strip the opening `---` line,
    // then scan subsequent lines for `key: value` pairs, stopping at the first
    // line that is clearly body — a blank line or a non-`key:value` line. The
    // remainder is the body; the leaked `---` must NOT end up in `content`.
    const afterFence = raw.slice(opener[0].length);
    const lines = afterFence.split(/\r?\n/);
    const data: Record<string, unknown> = {};

    let bodyStart = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const kv = SIMPLE_KV.exec(line);
      if (line.trim() === "" || !kv) {
        // First clearly-body line: stop recovering metadata here.
        bodyStart = line.trim() === "" ? i + 1 : i;
        break;
      }
      storeKeyValue(data, kv);
      bodyStart = i + 1;
    }

    return {
      data,
      content: lines.slice(bodyStart).join("\n"),
      degraded: true,
    };
  }

  // No recognizable fence at all — treat the whole file as body content.
  return { data: {}, content: raw, degraded: true };
}

/** Recover `key: value` pairs from frontmatter lines, best-effort. */
function recoverKeyValues(lines: string[]): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const line of lines) {
    const kv = SIMPLE_KV.exec(line);
    if (kv) storeKeyValue(data, kv);
  }
  return data;
}

/** Normalize and store a SIMPLE_KV match into `data`, skipping bogus values. */
function storeKeyValue(
  data: Record<string, unknown>,
  kv: RegExpExecArray,
): void {
  if (kv[1] === undefined || kv[2] === undefined) return;
  const key = kv[1];
  let value = kv[2].trim();

  // A lone block-scalar indicator (`|`, `>`, `|-`, …) is not a real value —
  // the actual content lives in the following indented lines, which we don't
  // reconstruct here. Skip the key rather than storing a bogus `|` (#25).
  if (BLOCK_SCALAR_INDICATOR.test(value)) return;

  // Strip matching surrounding quotes if present.
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1);
  }
  if (value.length > 0) data[key] = value;
}
