/**
 * Setup hints for "claude.ai" account connectors.
 *
 * These connectors (Figma, Notion, …) are managed in the user's Claude account
 * and are NOT stored in any local file, so we can't sync them as config. But for
 * the well-known ones we DO know the underlying remote MCP endpoint, so we can
 * tell the user exactly how to add the equivalent server to Codex by hand.
 *
 * @since fork
 */

export interface ConnectorHint {
  /** Known remote MCP endpoint, or null when there's no portable Codex equivalent. */
  url: string | null;
  /** Short note shown to the user (e.g. an auth caveat). */
  note: string;
}

/** Keyed by a substring of the (prefix-stripped, lowercased) connector name. */
const HINTS: Record<string, ConnectorHint> = {
  figma: {
    url: "https://mcp.figma.com/mcp",
    note: "authenticate in Codex on first use",
  },
  notion: {
    url: "https://mcp.notion.com/mcp",
    note: "authenticate in Codex on first use",
  },
  linear: {
    url: "https://mcp.linear.app/mcp",
    note: "authenticate in Codex on first use",
  },
  atlassian: {
    url: "https://mcp.atlassian.com/v1/mcp",
    note: "authenticate in Codex on first use",
  },
  sentry: {
    url: "https://mcp.sentry.dev/mcp",
    note: "authenticate in Codex on first use",
  },
  // Google Workspace connectors are brokered by claude.ai — no portable endpoint.
  "google calendar": {
    url: null,
    note: "managed by claude.ai; no standalone Codex endpoint",
  },
  gmail: {
    url: null,
    note: "managed by claude.ai; no standalone Codex endpoint",
  },
  "google drive": {
    url: null,
    note: "managed by claude.ai; no standalone Codex endpoint",
  },
};

/** Strip a leading "claude.ai " label and lowercase. */
export function normalizeConnectorName(displayName: string): string {
  return displayName
    .replace(/^claude\.ai\s+/i, "")
    .trim()
    .toLowerCase();
}

/** Best-effort hint for a connector display name (matches by known substring). */
export function connectorHint(displayName: string): ConnectorHint | null {
  const norm = normalizeConnectorName(displayName);
  if (HINTS[norm]) return HINTS[norm];
  // Longest key first so "google calendar" wins over a hypothetical "google".
  const key = Object.keys(HINTS)
    .sort((a, b) => b.length - a.length)
    .find((k) => norm.includes(k));
  return key ? HINTS[key]! : null;
}

/** A Codex `config.toml` snippet to add a remote MCP server. */
export function codexSetupSnippet(name: string, url: string): string {
  const key = normalizeConnectorName(name).replace(/[^a-z0-9_-]+/g, "-");
  return `[mcp_servers.${key}]\nurl = "${url}"`;
}
