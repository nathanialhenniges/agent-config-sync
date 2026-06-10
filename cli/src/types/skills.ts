import type { ConfigLevel, ToolName } from "./config.js";
import type { Skill } from "./models.js";

export type SkillScope = ConfigLevel | "administrator" | "system" | "plugin";

export type SkillRootKind =
  | "native"
  | "shared"
  | "legacy"
  | "system"
  | "plugin";

export interface SkillRoot {
  id: string;
  tool: ToolName;
  path: string;
  scope: SkillScope;
  kind: SkillRootKind;
  access: "read-only" | "read-write";
  syncPolicy:
    | "inventory-only"
    | "source"
    | "destination"
    | "source-and-destination";
  priority: number;
  deprecated?: boolean;
  /** Prefix applied to names discovered below this root (for plugin namespacing). */
  namePrefix?: string;
}

export interface SkillOrigin {
  rootId: string;
  entryPath: string;
  realPath: string;
  isSymlink: boolean;
}

export interface SkillCandidate extends Skill {
  ref: string;
  root: SkillRoot;
  origin: SkillOrigin;
  enabled: boolean;
  syncEligible: boolean;
  effective: boolean;
}

export interface SkillDiagnostic {
  level: "warning" | "error";
  code:
    | "broken-symlink"
    | "symlink-cycle"
    | "unreadable-skill"
    | "support-file-outside-root"
    | "broken-support-symlink"
    | "support-file-cycle";
  path: string;
  message: string;
}

export interface SkillAlias {
  name: string;
  candidateRefs: string[];
}

export interface SkillConflict {
  name: string;
  candidateRefs: string[];
}

export interface SkillEquivalentGroup {
  name: string;
  candidateRefs: string[];
}

export interface SkillShadow {
  name: string;
  effectiveRef: string;
  candidateRefs: string[];
}

export interface SkillInventory {
  roots: SkillRoot[];
  candidates: SkillCandidate[];
  effectiveCandidates: SkillCandidate[];
  managedCandidates: SkillCandidate[];
  aliases: SkillAlias[];
  equivalents: SkillEquivalentGroup[];
  conflicts: SkillConflict[];
  shadowed: SkillShadow[];
  diagnostics: SkillDiagnostic[];
}
