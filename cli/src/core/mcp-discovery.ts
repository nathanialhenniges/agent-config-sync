/**
 * Discover the FULL Claude MCP picture for *display* (beyond the syncable set
 * the adapter returns for the current scope):
 *  - per-project servers across every project Claude knows about, and
 *  - account-level "claude.ai" connectors (which aren't file-syncable, but we
 *    can hint how to add the well-known ones to Codex).
 *
 * Read-only. Server values are never surfaced — only names/paths.
 *
 * @since fork
 */

import { homedir } from "node:os";
import { join } from "node:path";
import * as fileOps from "@src/utils/file-ops.js";
import { codexSetupSnippet, connectorHint } from "./connector-hints.js";

/** Servers (by name) Claude has configured for a specific project directory. */
export interface ProjectServers {
  project: string;
  servers: string[];
}

/** A claude.ai account connector + best-effort Codex setup guidance. */
export interface AccountConnector {
  name: string;
  /** Codex config.toml snippet to add the equivalent server, or null. */
  codexSnippet: string | null;
  note: string;
}

export interface ClaudeMcpExtras {
  projectServers: ProjectServers[];
  accountConnectors: AccountConnector[];
}

function recordNames(record: unknown): string[] {
  if (!record || typeof record !== "object") return [];
  return Object.keys(record as Record<string, unknown>);
}

async function mcpServerNames(path: string): Promise<string[]> {
  const data = await fileOps.readJSON<{ mcpServers?: Record<string, unknown> }>(
    path,
  );
  return recordNames(data?.mcpServers);
}

/**
 * Aggregate per-project servers across all projects in `~/.claude.json`, pulling
 * names from `projects[path].mcpServers`, `<path>/.mcp.json`, and
 * `<path>/.claude/settings.json` (+ `settings.local.json`). One entry per project
 * that has any; `exclude` drops a path (e.g. the current scope, already on the board).
 */
export async function discoverClaudeProjectServers(opts?: {
  exclude?: string;
  homeDir?: string;
}): Promise<ProjectServers[]> {
  const config = await fileOps.readJSON<{
    projects?: Record<string, { mcpServers?: Record<string, unknown> }>;
  }>(join(opts?.homeDir ?? homedir(), ".claude.json"));
  const projects = config?.projects ?? {};

  const out: ProjectServers[] = [];
  for (const path of Object.keys(projects)) {
    if (opts?.exclude && path === opts.exclude) continue;
    const set = new Set<string>(recordNames(projects[path]?.mcpServers));
    for (const n of await mcpServerNames(join(path, ".mcp.json"))) set.add(n);
    for (const n of await mcpServerNames(
      join(path, ".claude", "settings.json"),
    ))
      set.add(n);
    for (const n of await mcpServerNames(
      join(path, ".claude", "settings.local.json"),
    ))
      set.add(n);
    if (set.size > 0) out.push({ project: path, servers: [...set].sort() });
  }
  return out.sort((a, b) => a.project.localeCompare(b.project));
}

/**
 * The "claude.ai" account connectors recorded locally (display names only),
 * each with a best-effort Codex setup hint. NOTE: the backing marker
 * (`claudeAiMcpEverConnected`) is an approximate "ever connected" list, not the
 * live set — surface it as such.
 */
export async function discoverAccountConnectors(
  homeDir?: string,
): Promise<AccountConnector[]> {
  const config = await fileOps.readJSON<{ claudeAiMcpEverConnected?: unknown }>(
    join(homeDir ?? homedir(), ".claude.json"),
  );
  const raw = config?.claudeAiMcpEverConnected;
  const list = Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string")
    : [];

  return list.map((name) => {
    const hint = connectorHint(name);
    return {
      name,
      codexSnippet: hint?.url ? codexSetupSnippet(name, hint.url) : null,
      note: hint?.note ?? "managed by claude.ai; not stored in files",
    };
  });
}

export async function discoverClaudeExtras(opts?: {
  exclude?: string;
  homeDir?: string;
}): Promise<ClaudeMcpExtras> {
  return {
    projectServers: await discoverClaudeProjectServers(opts),
    accountConnectors: await discoverAccountConnectors(opts?.homeDir),
  };
}
