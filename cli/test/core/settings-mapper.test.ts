import { describe, expect, it } from "vitest";
import {
  claudeToCodex,
  claudeToNormalized,
  codexToClaude,
  codexToNormalized,
  normalizedToClaude,
  normalizedToCodex,
  parseMcpToolPattern,
} from "@src/core/settings-mapper.js";

describe("settings-mapper", () => {
  describe("parseMcpToolPattern", () => {
    it("parses mcp__server__tool", () => {
      expect(parseMcpToolPattern("mcp__linear__save_issue")).toEqual({
        server: "linear",
        tool: "save_issue",
      });
    });
    it("returns null for non-mcp patterns", () => {
      expect(parseMcpToolPattern("Bash(npm:*)")).toBeNull();
      expect(parseMcpToolPattern("WebSearch")).toBeNull();
    });
  });

  describe("claudeToNormalized", () => {
    it("derives read-only posture from a write/exec deny", () => {
      const { settings } = claudeToNormalized({
        deny: ["Bash", "Write", "Edit"],
      });
      expect(settings.posture).toBe("read-only");
    });

    it("defaults to workspace-write and reads web + mcp gating", () => {
      const { settings } = claudeToNormalized({
        allow: ["WebSearch", "Read"],
        ask: ["mcp__linear__save_issue"],
      });
      expect(settings.posture).toBe("workspace-write");
      expect(settings.webSearch).toBe(true);
      expect(settings.mcpToolApproval).toEqual({
        mcp__linear__save_issue: "ask",
      });
    });

    it("warns about scoped patterns with no Codex equivalent", () => {
      const { report } = claudeToNormalized({ allow: ["Bash(npm:*)"] });
      expect(report.warnings.join(" ")).toContain("no Codex equivalent");
    });
  });

  describe("normalizedToClaude", () => {
    it("synthesizes a deny list for read-only when no raw lists exist", () => {
      const { permissions } = normalizedToClaude({ posture: "read-only" });
      expect(permissions.deny).toEqual(
        expect.arrayContaining(["Bash", "Write", "Edit"]),
      );
    });

    it("preserves original Claude lists for fidelity", () => {
      const { permissions } = normalizedToClaude({
        posture: "workspace-write",
        rawClaudeAllow: ["Bash(npm:*)", "Read"],
      });
      expect(permissions.allow).toEqual(["Bash(npm:*)", "Read"]);
    });

    it("applies mcp tool gating into the right buckets", () => {
      const { permissions } = normalizedToClaude({
        posture: "workspace-write",
        rawClaudeAllow: ["Read"],
        mcpToolApproval: {
          mcp__linear__save_issue: "ask",
          mcp__github__delete: "deny",
        },
      });
      expect(permissions.ask).toContain("mcp__linear__save_issue");
      expect(permissions.deny).toContain("mcp__github__delete");
    });
  });

  describe("codexToNormalized", () => {
    it("maps sandbox_mode + web_search + per-tool approval", () => {
      const { settings } = codexToNormalized({
        sandbox_mode: "read-only",
        tools: { web_search: true },
        mcp_servers: {
          linear: { tools: { save_issue: { approval_mode: "approve" } } },
        },
      });
      expect(settings.posture).toBe("read-only");
      expect(settings.webSearch).toBe(true);
      expect(settings.mcpToolApproval).toEqual({
        mcp__linear__save_issue: "ask",
      });
    });

    it("infers full-access from approval_policy=never when sandbox absent", () => {
      const { settings } = codexToNormalized({ approval_policy: "never" });
      expect(settings.posture).toBe("full-access");
    });
  });

  describe("normalizedToCodex", () => {
    it("maps posture to sandbox_mode + approval_policy", () => {
      expect(normalizedToCodex({ posture: "read-only" }).config).toMatchObject({
        sandbox_mode: "read-only",
        approval_policy: "untrusted",
      });
      expect(
        normalizedToCodex({ posture: "full-access" }).config,
      ).toMatchObject({
        sandbox_mode: "danger-full-access",
        approval_policy: "never",
      });
    });

    it("maps ask-gated mcp tools to approval_mode=approve", () => {
      const { config } = normalizedToCodex({
        posture: "workspace-write",
        mcpToolApproval: { mcp__linear__save_issue: "ask" },
      });
      expect(config.mcp_servers?.linear?.tools?.save_issue?.approval_mode).toBe(
        "approve",
      );
    });

    it("warns that a single MCP tool cannot be hard-denied in Codex", () => {
      const { config, report } = normalizedToCodex({
        posture: "workspace-write",
        mcpToolApproval: { mcp__github__delete: "deny" },
      });
      expect(report.warnings.join(" ")).toContain("cannot hard-deny");
      // best-effort: still surfaced as require-approval
      expect(config.mcp_servers?.github?.tools?.delete?.approval_mode).toBe(
        "approve",
      );
    });
  });

  describe("end-to-end (mirrors the user's real config)", () => {
    it("claude -> codex: web search + linear approval + scoped-bash warning", () => {
      const { config, report } = claudeToCodex({
        allow: ["Bash(npm:*)", "WebSearch", "Read"],
        ask: ["mcp__linear__save_issue"],
      });
      expect(config.sandbox_mode).toBe("workspace-write");
      expect(config.tools?.web_search).toBe(true);
      expect(config.mcp_servers?.linear?.tools?.save_issue?.approval_mode).toBe(
        "approve",
      );
      expect(report.warnings.join(" ")).toContain("no Codex equivalent");
    });

    it("codex -> claude: linear per-tool approvals become ask rules", () => {
      const { permissions } = codexToClaude({
        mcp_servers: {
          linear: {
            tools: {
              research: { approval_mode: "approve" },
              save_issue: { approval_mode: "approve" },
            },
          },
        },
      });
      expect(permissions.ask).toEqual(
        expect.arrayContaining([
          "mcp__linear__research",
          "mcp__linear__save_issue",
        ]),
      );
    });

    it("posture round-trips read-only through Codex", () => {
      const { config } = claudeToCodex({ deny: ["Bash", "Write", "Edit"] });
      const { permissions } = codexToClaude(config);
      expect(permissions.deny).toEqual(
        expect.arrayContaining(["Bash", "Write", "Edit"]),
      );
    });
  });
});
