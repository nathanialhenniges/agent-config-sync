/**
 * MCP write merge contract.
 *
 * acs always read the target's existing MCP servers and wrote source servers
 * over them by name — implicitly merging, with no documented rule and no report
 * of what it kept vs. replaced. This makes that contract explicit:
 *
 * - "merge" (default): pre-existing target-only servers are PRESERVED; a server
 *   whose name matches an incoming source server is CLOBBERED (source wins).
 * - "overwrite": only source servers are written; pre-existing target-only
 *   servers are REMOVED.
 *
 * The user-facing way to fully mirror (drop target-only servers) remains
 * `acs sync --prune`, which surfaces the deletions in the reviewed plan.
 * `classifyMcpWrite` computes the report so adapters can return it on write.
 */

export type MCPMergeStrategy = "merge" | "overwrite";

/** Options for an MCP write. */
export interface MCPWriteOptions {
  /** How to reconcile with the target's existing servers (default "merge"). */
  strategy?: MCPMergeStrategy;
}

/** What a write did to the target's pre-existing servers. */
export interface MCPMergeReport {
  /** Target-only servers left untouched (merge) — empty on overwrite. */
  preserved: string[];
  /** Pre-existing servers replaced by a same-named source server. */
  clobbered: string[];
  /** Target-only servers dropped (overwrite) — empty on merge. */
  removed: string[];
}

/**
 * Classify what writing `incomingNames` over a target holding `existingNames`
 * does, under the given strategy. Ordering of `existingNames` is preserved.
 */
export function classifyMcpWrite(
  existingNames: string[],
  incomingNames: string[],
  strategy: MCPMergeStrategy = "merge",
): MCPMergeReport {
  const incoming = new Set(incomingNames);
  const targetOnly = existingNames.filter((name) => !incoming.has(name));
  const clobbered = existingNames.filter((name) => incoming.has(name));

  return strategy === "overwrite"
    ? { preserved: [], clobbered, removed: targetOnly }
    : { preserved: targetOnly, clobbered, removed: [] };
}
