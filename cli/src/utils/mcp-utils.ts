/**
 * MCP Server utilities
 * Shared logic for MCP server operations across adapters
 *
 * DRY: Centralizes MCP type inference to eliminate duplicate logic in adapters
 */

import type { ToolName } from "@src/types/config.js";
import type { MCPServer, MCPType } from "@src/types/models.js";

/**
 * Infer MCP server type from raw configuration
 * Determines whether server is stdio, http, or oauth based on config fields
 *
 * @param config - Raw server configuration object
 * @returns Inferred MCP type
 */
export function inferMCPType(config: Record<string, unknown>): MCPType {
  // An explicit, valid transport declaration always wins over heuristics.
  const declared = config.type;
  if (
    declared === "stdio" ||
    declared === "http" ||
    declared === "sse" ||
    declared === "oauth"
  ) {
    return declared;
  }

  const hasCommand = typeof config.command === "string";
  const hasAuth = config.auth !== undefined && typeof config.auth === "object";
  const hasUrl = typeof config.url === "string";

  // Priority: command (stdio) > auth (oauth) > url (http) > default (stdio)
  if (hasCommand) return "stdio";
  if (hasAuth) return "oauth";
  if (hasUrl) return "http";
  return "stdio";
}

/** Fields acs maps itself — never captured into `extra`. */
const RESERVED_MCP_KEYS = [
  "command",
  "args",
  "env",
  "url",
  "headers",
  "type",
  "auth",
];

/**
 * Build common optional fields for MCP server from raw config
 * Extracts command, args, env, url, headers fields if present, then carries
 * every remaining (unknown / tool-specific) key through into `server.extra`
 * so a normalize → compile round-trip is lossless.
 *
 * @param server - MCP server object to populate
 * @param rawConfig - Raw configuration object
 * @param consumedKeys - extra raw keys the calling adapter maps itself (e.g.
 *   Gemini's `httpUrl`), so they are not duplicated into `extra`
 * @param ownerTool - the tool this config was read from. When `extra` ends up
 *   non-empty, `server.extraFrom` is tagged with this so the write side can
 *   origin-gate it (only re-emit `extra` for the same tool, never cross-tool).
 */
export function populateCommonMCPFields(
  server: MCPServer,
  rawConfig: Record<string, unknown>,
  consumedKeys: string[] = [],
  ownerTool?: ToolName,
): void {
  if (rawConfig.command) {
    server.command = rawConfig.command as string;
  }
  if (rawConfig.args) {
    server.args = rawConfig.args as string[];
  }
  if (rawConfig.env) {
    server.env = rawConfig.env as Record<string, string>;
  }
  if (rawConfig.url) {
    server.url = rawConfig.url as string;
  }
  if (rawConfig.headers) {
    server.headers = rawConfig.headers as Record<string, string>;
  }

  const reserved = new Set([...RESERVED_MCP_KEYS, ...consumedKeys]);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawConfig)) {
    if (!reserved.has(key)) {
      extra[key] = value;
    }
  }
  if (Object.keys(extra).length > 0) {
    server.extra = extra;
    if (ownerTool) server.extraFrom = ownerTool;
  }
}
