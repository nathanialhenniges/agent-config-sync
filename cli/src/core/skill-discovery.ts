import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  SkillCandidate,
  SkillDiagnostic,
  SkillInventory,
  SkillRoot,
} from "@src/types/skills.js";
import * as fileOps from "@src/utils/file-ops.js";
import { parseFrontmatter } from "@src/utils/frontmatter.js";
import { hashSkill } from "@src/utils/hash.js";
import { readSupportFiles } from "@src/utils/support-files.js";

export async function discoverSkillInventory(
  roots: SkillRoot[],
  options?: { disabledSkillFiles?: string[] },
): Promise<SkillInventory> {
  const candidates: SkillCandidate[] = [];
  const diagnostics: SkillDiagnostic[] = [];
  const disabledSkillFiles = new Set(options?.disabledSkillFiles ?? []);

  for (const root of roots) {
    const entries = await fileOps.readdir(root.path, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;

      const entryPath = join(root.path, entry.name);
      let targetStats;
      try {
        targetStats = await fileOps.stat(entryPath);
      } catch (error) {
        if (
          entry.isSymbolicLink() &&
          (error as NodeJS.ErrnoException).code === "ELOOP"
        ) {
          diagnostics.push({
            level: "warning",
            code: "symlink-cycle",
            path: entryPath,
            message: `Circular skill symlink: ${entryPath}`,
          });
          continue;
        }
        diagnostics.push({
          level: "warning",
          code: "unreadable-skill",
          path: entryPath,
          message: `Failed to inspect skill ${entryPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
        continue;
      }
      if (!targetStats?.isDirectory()) {
        if (entry.isSymbolicLink()) {
          diagnostics.push({
            level: "warning",
            code: "broken-symlink",
            path: entryPath,
            message: `Broken skill symlink: ${entryPath}`,
          });
        }
        continue;
      }

      try {
        const [entryStats, canonicalPath, raw] = await Promise.all([
          lstat(entryPath),
          realpath(entryPath),
          readFile(join(entryPath, "SKILL.md"), "utf-8"),
        ]);
        const parsed = parseFrontmatter(raw);
        const logicalName = `${root.namePrefix ?? ""}${entry.name}`;
        const enabled = !disabledSkillFiles.has(
          join(canonicalPath, "SKILL.md"),
        );
        const skill: SkillCandidate = {
          name: logicalName,
          content: parsed.content,
          hash: "",
          ref: `${root.id}:${entry.name}`,
          root,
          origin: {
            rootId: root.id,
            entryPath,
            realPath: canonicalPath,
            isSymlink: entryStats.isSymbolicLink(),
          },
          enabled,
          syncEligible:
            enabled &&
            root.access === "read-write" &&
            root.syncPolicy !== "inventory-only",
          effective: false,
        };

        if (typeof parsed.data.description === "string") {
          skill.description = parsed.data.description;
        }
        if (Object.keys(parsed.data).length > 0) {
          skill.metadata = parsed.data;
        }

        const supportFiles = await readSupportFiles(entryPath, {
          exclude: (relativePath) => relativePath === "SKILL.md",
          onDiagnostic: (diagnostic) => {
            diagnostics.push({
              level: "warning",
              ...diagnostic,
            });
          },
        });
        if (Object.keys(supportFiles).length > 0) {
          skill.supportFiles = supportFiles;
        }

        skill.hash = hashSkill(skill);
        candidates.push(skill);
      } catch (error) {
        // A directory with no SKILL.md (or one that vanished mid-scan) simply
        // isn't a skill — skip it silently rather than warning about a stray dir.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          continue;
        }
        diagnostics.push({
          level: "warning",
          code: "unreadable-skill",
          path: entryPath,
          message: `Failed to read skill ${entryPath}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }
  }

  candidates.sort(
    (a, b) =>
      b.root.priority - a.root.priority ||
      a.name.localeCompare(b.name) ||
      a.ref.localeCompare(b.ref),
  );

  const aliases: SkillInventory["aliases"] = [];
  const equivalents: SkillInventory["equivalents"] = [];
  const conflicts: SkillInventory["conflicts"] = [];
  const shadowed: SkillInventory["shadowed"] = [];
  const effectiveCandidates: SkillCandidate[] = [];
  const managedCandidates: SkillCandidate[] = [];
  const byName = new Map<string, SkillCandidate[]>();

  for (const candidate of candidates) {
    const group = byName.get(candidate.name) ?? [];
    group.push(candidate);
    byName.set(candidate.name, group);
  }

  for (const [name, group] of byName) {
    const byRealPath = new Map<string, SkillCandidate[]>();
    for (const candidate of group) {
      const pathGroup = byRealPath.get(candidate.origin.realPath) ?? [];
      pathGroup.push(candidate);
      byRealPath.set(candidate.origin.realPath, pathGroup);
    }
    for (const pathGroup of byRealPath.values()) {
      if (pathGroup.length > 1) {
        aliases.push({
          name,
          candidateRefs: pathGroup.map((candidate) => candidate.ref),
        });
      }
    }

    const hashes = new Set(group.map((candidate) => candidate.hash));
    if (hashes.size > 1) {
      conflicts.push({
        name,
        candidateRefs: group.map((candidate) => candidate.ref),
      });
    } else if (byRealPath.size > 1) {
      equivalents.push({
        name,
        candidateRefs: group.map((candidate) => candidate.ref),
      });
    }

    const effective = group.find((candidate) => candidate.enabled);
    if (effective) {
      effective.effective = true;
      effectiveCandidates.push(effective);
      const lowerPriority = group.filter(
        (candidate) => candidate.enabled && candidate.ref !== effective.ref,
      );
      if (lowerPriority.length > 0) {
        shadowed.push({
          name,
          effectiveRef: effective.ref,
          candidateRefs: lowerPriority.map((candidate) => candidate.ref),
        });
      }
    }

    const managed = group.find(
      (candidate) => candidate.enabled && candidate.syncEligible,
    );
    if (managed) managedCandidates.push(managed);
  }

  return {
    roots,
    candidates,
    effectiveCandidates,
    managedCandidates,
    aliases,
    equivalents,
    conflicts,
    shadowed,
    diagnostics,
  };
}
