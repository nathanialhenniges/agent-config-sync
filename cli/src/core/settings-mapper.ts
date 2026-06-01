/**
 * Settings / permissions mapper (Claude Code <-> Codex)
 *
 * The two tools model "what is the agent allowed to do" very differently:
 *
 *   Claude Code (.claude/settings.json):
 *     permissions: { allow: string[], deny: string[], ask: string[] }
 *     fine-grained tool patterns, e.g. "Bash(npm:*)", "Read(./src/**)",
 *     "WebSearch", "mcp__linear__save_issue".
 *
 *   Codex (~/.codex/config.toml):
 *     approval_policy = "untrusted" | "on-failure" | "on-request" | "never"
 *     sandbox_mode    = "read-only" | "workspace-write" | "danger-full-access"
 *     [tools] web_search = true
 *     [mcp_servers.<srv>.tools.<tool>] approval_mode = "approve"
 *
 * There is NO lossless 1:1 mapping. This module normalizes both into a shared
 * `NormalizedSettings` (a lowest-common-denominator "posture" + the pieces that
 * DO translate) and translates back, emitting an explicit `MappingReport` of
 * everything that could not be represented. It is intentionally PURE (no file
 * IO) so it is trivially testable; the sync command does read/merge/write in a
 * later phase.
 *
 * Codex key names are centralized in CODEX_KEYS below and reflect the keys seen
 * in real config.toml files (e.g. `[mcp_servers.X.tools.Y].approval_mode`); the
 * sandbox/approval/web-search keys follow Codex docs and should be re-verified
 * against the installed Codex version during integration.
 *
 * @since fork
 */

/** Coarse capability posture both tools can express. */
export type Posture = "read-only" | "workspace-write" | "full-access";

/** Per-tool gating outcome. */
export type ToolApproval = "allow" | "ask" | "deny";

/** Claude's permissions block. */
export interface ClaudePermissions {
  allow?: string[];
  deny?: string[];
  ask?: string[];
}

/** Relevant subset of Codex config.toml. */
export interface CodexSettings {
  approval_policy?: string;
  sandbox_mode?: string;
  tools?: { web_search?: boolean };
  /** top-level fallback some configs use */
  web_search?: boolean;
  mcp_servers?: Record<
    string,
    { tools?: Record<string, { approval_mode?: string }> }
  >;
}

/** Tool-neutral normalized form. */
export interface NormalizedSettings {
  /** Coarse capability posture. */
  posture: Posture;
  /** Web search/fetch enabled. undefined = unspecified. */
  webSearch?: boolean;
  /** "mcp__<server>__<tool>" -> approval. */
  mcpToolApproval?: Record<string, ToolApproval>;
  /** Original Claude lists, retained for lossless Claude->...->Claude round-trips. */
  rawClaudeAllow?: string[];
  rawClaudeDeny?: string[];
  rawClaudeAsk?: string[];
}

/** Lossy-conversion log. */
export interface MappingReport {
  warnings: string[];
}

// ── Mapping tables ──────────────────────────────────────────────────────────

const POSTURE_TO_SANDBOX: Record<Posture, string> = {
  "read-only": "read-only",
  "workspace-write": "workspace-write",
  "full-access": "danger-full-access",
};

const SANDBOX_TO_POSTURE: Record<string, Posture> = {
  "read-only": "read-only",
  "workspace-write": "workspace-write",
  "danger-full-access": "full-access",
};

const POSTURE_TO_APPROVAL_POLICY: Record<Posture, string> = {
  "read-only": "untrusted",
  "workspace-write": "on-request",
  "full-access": "never",
};

/** Bare Claude tools whose presence in `deny` signals a read-only posture. */
const WRITE_EXEC_TOOLS = new Set([
  "Bash",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
]);
const WEB_TOOLS = new Set(["WebSearch", "WebFetch"]);

/** Centralized Codex key names (verify against installed Codex version). */
export const CODEX_KEYS = {
  approvalPolicy: "approval_policy",
  sandboxMode: "sandbox_mode",
  webSearchTable: "tools",
  webSearchKey: "web_search",
  mcpServers: "mcp_servers",
  approvalMode: "approval_mode",
} as const;

// ── Helpers ───────────────────────────────────────────────────────────────

const MCP_PATTERN = /^mcp__(.+?)__(.+)$/;

/** Parse a Claude "mcp__server__tool" pattern. Returns null if not one. */
export function parseMcpToolPattern(
  pattern: string,
): { server: string; tool: string } | null {
  const m = pattern.match(MCP_PATTERN);
  if (!m) return null;
  return { server: m[1]!, tool: m[2]! };
}

/** A bare tool token has no "(...)" scope, e.g. "Bash" not "Bash(npm:*)". */
function isBareTool(pattern: string): boolean {
  return !pattern.includes("(");
}

function uniq(items: string[]): string[] {
  return Array.from(new Set(items));
}

// ── Claude -> Normalized ────────────────────────────────────────────────────

export function claudeToNormalized(perm: ClaudePermissions): {
  settings: NormalizedSettings;
  report: MappingReport;
} {
  const allow = perm.allow ?? [];
  const deny = perm.deny ?? [];
  const ask = perm.ask ?? [];
  const warnings: string[] = [];

  // Posture: a bare write/exec tool in `deny` means read-only; otherwise the
  // normal workspace-write default. Claude has no clean "full-access" signal,
  // so we never infer it (the safe direction).
  const deniesWriteExec = deny.some(
    (p) => isBareTool(p) && WRITE_EXEC_TOOLS.has(p),
  );
  const posture: Posture = deniesWriteExec ? "read-only" : "workspace-write";

  // Web search.
  let webSearch: boolean | undefined;
  if (allow.some((p) => WEB_TOOLS.has(p))) webSearch = true;
  else if (deny.some((p) => WEB_TOOLS.has(p))) webSearch = false;

  // Per-MCP-tool gating.
  const mcpToolApproval: Record<string, ToolApproval> = {};
  const collect = (list: string[], outcome: ToolApproval) => {
    for (const p of list) {
      if (parseMcpToolPattern(p)) mcpToolApproval[p] = outcome;
    }
  };
  collect(allow, "allow");
  collect(ask, "ask");
  collect(deny, "deny");

  // Warn about fine-grained patterns that don't survive to Codex.
  const nonMappable = [...allow, ...deny, ...ask].filter(
    (p) =>
      !parseMcpToolPattern(p) &&
      !WEB_TOOLS.has(p) &&
      !(isBareTool(p) && WRITE_EXEC_TOOLS.has(p)) &&
      !isBareTool(p), // scoped patterns like "Bash(npm:*)"
  );
  if (nonMappable.length > 0) {
    warnings.push(
      `Claude has ${nonMappable.length} scoped permission pattern(s) with no Codex equivalent ` +
        `(e.g. ${nonMappable.slice(0, 3).join(", ")}); they are preserved for Claude but not represented in Codex.`,
    );
  }

  const settings: NormalizedSettings = { posture };
  if (webSearch !== undefined) settings.webSearch = webSearch;
  if (Object.keys(mcpToolApproval).length > 0)
    settings.mcpToolApproval = mcpToolApproval;
  if (allow.length) settings.rawClaudeAllow = allow;
  if (deny.length) settings.rawClaudeDeny = deny;
  if (ask.length) settings.rawClaudeAsk = ask;

  return { settings, report: { warnings } };
}

// ── Normalized -> Claude ────────────────────────────────────────────────────

export function normalizedToClaude(ns: NormalizedSettings): {
  permissions: ClaudePermissions;
  report: MappingReport;
} {
  const warnings: string[] = [];

  // Prefer the original Claude lists for fidelity; otherwise synthesize from
  // posture so a Codex-sourced normalization still yields sensible Claude rules.
  const allow = [...(ns.rawClaudeAllow ?? [])];
  const deny = [...(ns.rawClaudeDeny ?? [])];
  const ask = [...(ns.rawClaudeAsk ?? [])];

  const hasRaw = Boolean(
    ns.rawClaudeAllow || ns.rawClaudeDeny || ns.rawClaudeAsk,
  );
  if (!hasRaw) {
    if (ns.posture === "read-only") {
      deny.push("Bash", "Write", "Edit");
    } else if (ns.posture === "workspace-write") {
      allow.push("Bash", "Write", "Edit");
    } else {
      // full-access: allow broadly. Claude's true bypass is a run mode, not a
      // permission, so this is the closest permission-level expression.
      allow.push("Bash", "Write", "Edit");
      warnings.push(
        "Codex full-access maps to a broad Claude allowlist; Claude's full bypass " +
          "is a run mode (not a permission) and is not set here.",
      );
    }

    if (ns.webSearch === true) allow.push("WebSearch", "WebFetch");
    else if (ns.webSearch === false) deny.push("WebSearch", "WebFetch");
  }

  // Per-MCP-tool gating (applied regardless of raw, since these DO translate).
  if (ns.mcpToolApproval) {
    for (const [pattern, outcome] of Object.entries(ns.mcpToolApproval)) {
      const bucket =
        outcome === "allow" ? allow : outcome === "ask" ? ask : deny;
      if (!bucket.includes(pattern)) bucket.push(pattern);
    }
  }

  const permissions: ClaudePermissions = {};
  if (allow.length) permissions.allow = uniq(allow);
  if (deny.length) permissions.deny = uniq(deny);
  if (ask.length) permissions.ask = uniq(ask);

  return { permissions, report: { warnings } };
}

// ── Codex -> Normalized ─────────────────────────────────────────────────────

export function codexToNormalized(codex: CodexSettings): {
  settings: NormalizedSettings;
  report: MappingReport;
} {
  const warnings: string[] = [];

  // Posture from sandbox_mode; fall back to approval_policy === "never".
  let posture: Posture = "workspace-write";
  if (codex.sandbox_mode && SANDBOX_TO_POSTURE[codex.sandbox_mode]) {
    posture = SANDBOX_TO_POSTURE[codex.sandbox_mode]!;
  } else if (codex.approval_policy === "never") {
    posture = "full-access";
  }

  // Web search (table form preferred, top-level fallback).
  let webSearch: boolean | undefined;
  if (typeof codex.tools?.web_search === "boolean")
    webSearch = codex.tools.web_search;
  else if (typeof codex.web_search === "boolean") webSearch = codex.web_search;

  // Per-MCP-tool approval.
  const mcpToolApproval: Record<string, ToolApproval> = {};
  for (const [server, srvCfg] of Object.entries(codex.mcp_servers ?? {})) {
    for (const [tool, toolCfg] of Object.entries(srvCfg.tools ?? {})) {
      const mode = toolCfg.approval_mode;
      if (!mode) continue;
      const key = `mcp__${server}__${tool}`;
      // Codex "approve" = require approval => Claude "ask".
      mcpToolApproval[key] = mode === "never" ? "deny" : "ask";
    }
  }

  const settings: NormalizedSettings = { posture };
  if (webSearch !== undefined) settings.webSearch = webSearch;
  if (Object.keys(mcpToolApproval).length > 0)
    settings.mcpToolApproval = mcpToolApproval;

  return { settings, report: { warnings } };
}

// ── Normalized -> Codex ─────────────────────────────────────────────────────

/**
 * Produce ONLY the managed Codex keys, to be merged into an existing
 * config.toml (model/personality/projects/etc. must be preserved by the caller).
 */
export function normalizedToCodex(ns: NormalizedSettings): {
  config: CodexSettings;
  report: MappingReport;
} {
  const warnings: string[] = [];
  const config: CodexSettings = {
    approval_policy: POSTURE_TO_APPROVAL_POLICY[ns.posture],
    sandbox_mode: POSTURE_TO_SANDBOX[ns.posture],
  };

  if (ns.webSearch !== undefined) {
    config.tools = { web_search: ns.webSearch };
  }

  if (ns.mcpToolApproval) {
    const mcpServers: NonNullable<CodexSettings["mcp_servers"]> = {};
    for (const [pattern, outcome] of Object.entries(ns.mcpToolApproval)) {
      const parsed = parseMcpToolPattern(pattern);
      if (!parsed) continue;
      if (outcome === "allow") continue; // default; no entry needed

      if (outcome === "deny") {
        warnings.push(
          `Codex cannot hard-deny a single MCP tool (${pattern}); mapped to require-approval instead.`,
        );
      }
      mcpServers[parsed.server] ??= { tools: {} };
      mcpServers[parsed.server]!.tools![parsed.tool] = {
        approval_mode: "approve",
      };
    }
    if (Object.keys(mcpServers).length > 0) config.mcp_servers = mcpServers;
  }

  return { config, report: { warnings } };
}

// ── Convenience: cross-tool one-shots ────────────────────────────────────────

export function claudeToCodex(perm: ClaudePermissions): {
  config: CodexSettings;
  report: MappingReport;
} {
  const { settings, report: r1 } = claudeToNormalized(perm);
  const { config, report: r2 } = normalizedToCodex(settings);
  return { config, report: { warnings: [...r1.warnings, ...r2.warnings] } };
}

export function codexToClaude(codex: CodexSettings): {
  permissions: ClaudePermissions;
  report: MappingReport;
} {
  const { settings, report: r1 } = codexToNormalized(codex);
  const { permissions, report: r2 } = normalizedToClaude(settings);
  return {
    permissions,
    report: { warnings: [...r1.warnings, ...r2.warnings] },
  };
}
