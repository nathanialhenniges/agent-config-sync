/**
 * Skills catalog.
 *
 * A catalog is a JSON manifest of installable skills. acs ships a small starter
 * catalog (bundled) but the source is pluggable: pass a local path or an https
 * URL to point at your own (e.g. a team/company catalog). `suggest` matches the
 * catalog against tags auto-detected from the project's manifests.
 *
 * @since fork
 */

import { join } from "node:path";
import * as fileOps from "@src/utils/file-ops.js";
import bundledCatalog from "../data/skills-catalog.json";

export interface CatalogSkill {
  name: string;
  description: string;
  tags: string[];
  content: string;
}

export interface SkillCatalog {
  version: number;
  skills: CatalogSkill[];
}

/** The bundled starter catalog (no network/config required). */
export function bundled(): SkillCatalog {
  return bundledCatalog as SkillCatalog;
}

/**
 * Load a catalog. `source` may be an https URL or a local file path; when
 * omitted, the bundled starter catalog is returned.
 */
export async function loadCatalog(source?: string): Promise<SkillCatalog> {
  if (!source) return bundled();

  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source);
    if (!res.ok) {
      throw new Error(`Failed to fetch catalog (${res.status}): ${source}`);
    }
    return (await res.json()) as SkillCatalog;
  }

  const data = await fileOps.readJSON<SkillCatalog>(source);
  if (!data) throw new Error(`Catalog not found: ${source}`);
  return data;
}

export function findSkill(
  catalog: SkillCatalog,
  name: string,
): CatalogSkill | undefined {
  return catalog.skills.find((s) => s.name === name);
}

/** Catalog skills whose tags intersect the given tags. */
export function suggestSkills(
  catalog: SkillCatalog,
  tags: string[],
): CatalogSkill[] {
  const wanted = new Set(tags);
  return catalog.skills.filter((s) => s.tags.some((t) => wanted.has(t)));
}

/** Known dependency name -> catalog tag(s). */
const DEP_TAGS: Record<string, string[]> = {
  typescript: ["typescript"],
  react: ["react", "frontend"],
  next: ["nextjs", "react", "frontend"],
  vue: ["vue", "frontend"],
  svelte: ["svelte", "frontend"],
  express: ["express", "node"],
  fastify: ["node"],
};

/**
 * Auto-detect tags from a project's manifests (package.json, Cargo.toml, …).
 * Used by `suggest` to recommend relevant skills.
 */
export async function detectProjectTags(projectDir: string): Promise<string[]> {
  const tags = new Set<string>(["general"]);

  const pkg = await fileOps.readJSON<{
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  }>(join(projectDir, "package.json"));
  if (pkg) {
    tags.add("node");
    tags.add("javascript");
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const [dep, depTags] of Object.entries(DEP_TAGS)) {
      if (deps[dep]) depTags.forEach((t) => tags.add(t));
    }
  }

  if (await fileOps.pathExists(join(projectDir, "Cargo.toml")))
    tags.add("rust");
  if (await fileOps.pathExists(join(projectDir, "go.mod"))) tags.add("go");
  if (
    (await fileOps.pathExists(join(projectDir, "pyproject.toml"))) ||
    (await fileOps.pathExists(join(projectDir, "requirements.txt")))
  ) {
    tags.add("python");
  }

  // tsconfig.json implies TypeScript even without the dep listed.
  if (await fileOps.pathExists(join(projectDir, "tsconfig.json"))) {
    tags.add("typescript");
  }

  return [...tags];
}
