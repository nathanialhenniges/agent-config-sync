/**
 * Exportable / replayable sync plans.
 *
 * `acs plan --json` serializes a computed SyncPlan to stdout; `acs sync
 * --plan-file <path>` applies that exact plan without recomputing the diff —
 * decoupling decide-from-do (review/approve a plan, then apply precisely it).
 *
 * Because the plan is applied later, the source may have changed in between.
 * Each create/update operation records the source item's hash at plan time
 * (`newHash`), so `findStaleOperations` can flag any item whose current source
 * hash no longer matches — the caller refuses to apply a stale plan unless
 * forced.
 */

import { readFile } from "node:fs/promises";
import type { SourceData } from "@src/commands/sync.js";
import type { ItemType } from "@src/types/manifest.js";
import type { SyncPlan } from "@src/types/plan.js";

/** An operation whose source item no longer matches the captured plan. */
export interface StaleOperation {
  itemType: ItemType;
  name: string;
}

/** Map an item type to its array on SourceData. */
const SOURCE_FIELD: Record<ItemType, keyof SourceData> = {
  skill: "skills",
  mcp: "mcpServers",
  agent: "agents",
  command: "commands",
};

/**
 * Read and parse a previously-exported sync plan.
 * @throws a clear Error when the file is missing, not JSON, or not a sync plan.
 */
export async function loadPlanFile(path: string): Promise<SyncPlan> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch {
    throw new Error(`Plan file not found: ${path}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Plan file is not valid JSON: ${path}`);
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { diffs?: unknown }).diffs !== "object" ||
    (parsed as { diffs?: unknown }).diffs === null
  ) {
    throw new Error(`Plan file is not a valid sync plan: ${path}`);
  }

  return parsed as SyncPlan;
}

/**
 * Find operations in `plan` whose source item has changed (or vanished) since
 * the plan was captured — i.e. the plan is stale relative to `source`.
 * Only create/update operations (which carry `newHash`) are checked.
 */
export function findStaleOperations(
  plan: SyncPlan,
  source: SourceData,
): StaleOperation[] {
  const stale: StaleOperation[] = [];
  const seen = new Set<string>();

  for (const diff of Object.values(plan.diffs)) {
    if (!diff) continue;
    for (const op of [...diff.toCreate, ...diff.toUpdate]) {
      if (!op.newHash) continue;
      const key = `${op.itemType}/${op.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const items = source[SOURCE_FIELD[op.itemType]] as Array<{
        name: string;
        hash: string;
      }>;
      const current = items.find((i) => i.name === op.name);
      if (!current || current.hash !== op.newHash) {
        stale.push({ itemType: op.itemType, name: op.name });
      }
    }
  }

  return stale;
}
