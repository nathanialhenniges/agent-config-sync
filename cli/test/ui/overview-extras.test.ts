import { describe, expect, it } from "vitest";
import { renderOverview, type Overview } from "@src/ui/overview.js";

describe("renderOverview — claude extras", () => {
  const overview: Overview = {
    tools: ["claude-code", "codex"],
    level: "user",
    surfaces: [],
    claudeExtras: {
      projectServers: [
        { project: "/Users/x/kiwigrid/figma", servers: ["figma"] },
        {
          project: "/Users/x/kiwigrid/mcp-tests/rovo",
          servers: ["atlassian-rovo"],
        },
      ],
      accountConnectors: [
        {
          name: "claude.ai Figma",
          codexSnippet:
            '[mcp_servers.figma]\nurl = "https://mcp.figma.com/mcp"',
          note: "authenticate in Codex on first use",
        },
        {
          name: "claude.ai Gmail",
          codexSnippet: null,
          note: "managed by claude.ai; no standalone Codex endpoint",
        },
      ],
    },
  };

  it("lists project-scoped servers and account connectors with Codex hints", () => {
    const out = renderOverview(overview);
    expect(out).toContain("other MCP servers");
    // project-scoped, file-based servers that were previously invisible
    expect(out).toContain("figma");
    expect(out).toContain("atlassian-rovo");
    // account connector with a setup snippet
    expect(out).toContain("claude.ai Figma");
    expect(out).toContain("[mcp_servers.figma]");
    expect(out).toContain("https://mcp.figma.com/mcp");
    // account connector with no portable endpoint
    expect(out).toContain("claude.ai Gmail");
    expect(out).toContain("managed by claude.ai");
  });

  it("omits the extras section when there are none", () => {
    const out = renderOverview({
      tools: overview.tools,
      level: overview.level,
      surfaces: overview.surfaces,
    });
    expect(out).not.toContain("other MCP servers");
  });
});
