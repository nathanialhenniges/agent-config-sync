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

/** A single top-level `key: value` line (skips list items, nesting, blanks). */
const SIMPLE_KV = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/;

export function parseFrontmatter(raw: string): ParsedFrontmatter {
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
  if (!match || match[1] === undefined) {
    // No recognizable fence — treat the whole file as body content.
    return { data: {}, content: raw, degraded: true };
  }

  const block = match[1];
  const body = raw.slice(match[0].length);
  const data: Record<string, unknown> = {};

  for (const line of block.split(/\r?\n/)) {
    const kv = SIMPLE_KV.exec(line);
    if (!kv || kv[1] === undefined || kv[2] === undefined) continue;
    const key = kv[1];
    let value = kv[2].trim();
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

  return { data, content: body, degraded: true };
}
