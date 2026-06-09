/**
 * MCP server validation.
 *
 * acs infers a transport for every MCP server (see `inferMCPType`) and then
 * writes it into each tool's native format. Nothing verified that the server
 * actually carried the fields its transport requires — so a stdio server with
 * no `command`, or an http server with no `url`, was written out as a broken
 * entry (e.g. Claude Code emitted `"name": {}`) instead of being caught.
 *
 * These checks validate the *normalized* MCPServer against its declared
 * transport so malformed servers are caught and skipped before any target
 * config is written. Validation is intentionally about required-by-transport
 * fields, not heuristics — it reports actionable problems, never guesses.
 */

import type { MCPServer } from "@src/types/models.js";

/** A server that failed validation, with human-readable reasons. */
export interface InvalidMCPServer {
  server: MCPServer;
  problems: string[];
}

/** Result of splitting a server list into writable vs. malformed. */
export interface MCPPartition {
  valid: MCPServer[];
  invalid: InvalidMCPServer[];
}

/**
 * Validate a single normalized MCP server.
 * @returns a list of problems; empty means the server is well-formed.
 */
export function validateMCPServer(server: MCPServer): string[] {
  const problems: string[] = [];

  if (!server.name || server.name.trim() === "") {
    problems.push("server has no name");
  }

  switch (server.type) {
    case "stdio":
      if (!server.command || server.command.trim() === "") {
        problems.push("stdio server requires a non-empty 'command'");
      }
      break;
    case "http":
    case "sse":
      if (!server.url || server.url.trim() === "") {
        problems.push(`${server.type} server requires a 'url'`);
      }
      break;
    case "oauth":
      if (!server.url || server.url.trim() === "") {
        problems.push("oauth server requires a 'url'");
      }
      // `auth` is optional (some flows authenticate dynamically), but if it is
      // present it must carry a client_id — a half-populated block is a bug.
      if (
        server.auth &&
        (!server.auth.client_id || server.auth.client_id.trim() === "")
      ) {
        problems.push("oauth 'auth' requires a 'client_id'");
      }
      break;
    default:
      problems.push(`unknown transport type '${String(server.type)}'`);
  }

  return problems;
}

/**
 * Split a list of servers into well-formed (`valid`) and malformed (`invalid`),
 * preserving input order within each bucket.
 */
export function partitionValidMCPServers(servers: MCPServer[]): MCPPartition {
  const valid: MCPServer[] = [];
  const invalid: InvalidMCPServer[] = [];

  for (const server of servers) {
    const problems = validateMCPServer(server);
    if (problems.length === 0) {
      valid.push(server);
    } else {
      invalid.push({ server, problems });
    }
  }

  return { valid, invalid };
}
