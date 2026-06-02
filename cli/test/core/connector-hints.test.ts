import { describe, expect, it } from "vitest";
import {
  codexSetupSnippet,
  connectorHint,
  normalizeConnectorName,
} from "@src/core/connector-hints.js";

describe("connector-hints", () => {
  it("matches known connectors (claude.ai prefix + substring)", () => {
    expect(connectorHint("claude.ai Figma")?.url).toBe(
      "https://mcp.figma.com/mcp",
    );
    expect(connectorHint("Notion")?.url).toBe("https://mcp.notion.com/mcp");
    expect(connectorHint("claude.ai Atlassian Cloud Kiwigrid")?.url).toBe(
      "https://mcp.atlassian.com/v1/mcp",
    );
  });

  it("returns url:null for account-brokered connectors", () => {
    expect(connectorHint("claude.ai Google Calendar")?.url).toBeNull();
    expect(connectorHint("claude.ai Gmail")?.url).toBeNull();
  });

  it("returns null for unknown connectors", () => {
    expect(connectorHint("claude.ai Totally Unknown Thing")).toBeNull();
  });

  it("normalizes and builds a codex snippet", () => {
    expect(normalizeConnectorName("claude.ai Figma")).toBe("figma");
    expect(
      codexSetupSnippet("claude.ai Figma", "https://mcp.figma.com/mcp"),
    ).toBe('[mcp_servers.figma]\nurl = "https://mcp.figma.com/mcp"');
  });
});
