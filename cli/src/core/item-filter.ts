/**
 * Declarative per-surface item filtering.
 *
 * A project can scope which items sync by name via `filters` in `.acs.json`
 * (e.g. only `include: ["team-*"]` skills, or `exclude: ["*-wip"]`). The filter
 * is applied symmetrically to BOTH the source and the target item lists inside
 * the diff, so an excluded item is never created/updated AND never pruned —
 * acs simply leaves it alone.
 *
 * Globs are intentionally minimal (no dependency): `*` matches any run of
 * characters and `?` matches a single character; everything else is literal.
 */

/** Per-surface include/exclude globs (matched against item names). */
export interface SurfaceFilter {
  /** If non-empty, only items matching one of these globs are kept. */
  include?: string[];
  /** Items matching any of these globs are dropped. */
  exclude?: string[];
}

/** Match a name against a minimal glob (`*` and `?` wildcards). */
export function matchesGlob(name: string, pattern: string): boolean {
  let re = "";
  for (const ch of pattern) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(name);
}

/**
 * Filter named items by a surface filter. Include (when non-empty) is a
 * whitelist applied first; exclude then removes matches. No filter — or an
 * empty include with no exclude — returns the items unchanged.
 */
export function applyItemFilter<T extends { name: string }>(
  items: T[],
  filter?: SurfaceFilter,
): T[] {
  if (!filter) return items;
  let result = items;
  if (filter.include && filter.include.length > 0) {
    const include = filter.include;
    result = result.filter((item) =>
      include.some((pattern) => matchesGlob(item.name, pattern)),
    );
  }
  if (filter.exclude && filter.exclude.length > 0) {
    const exclude = filter.exclude;
    result = result.filter(
      (item) => !exclude.some((pattern) => matchesGlob(item.name, pattern)),
    );
  }
  return result;
}
