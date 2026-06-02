import mockFs from "mock-fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const FAKE_HOME = "/home-x";
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => FAKE_HOME };
});

import {
  discoverAccountConnectors,
  discoverClaudeProjectServers,
} from "@src/core/mcp-discovery.js";

describe("mcp-discovery", () => {
  afterEach(() => mockFs.restore());

  it("aggregates per-project servers from projects map + .mcp.json + .claude/settings.json", async () => {
    mockFs({
      [`${FAKE_HOME}/.claude.json`]: JSON.stringify({
        projects: {
          "/proj/a": { mcpServers: { foo: { command: "x" } } },
          "/proj/b": { mcpServers: {} },
        },
      }),
      "/proj/a/.claude/settings.json": JSON.stringify({
        mcpServers: { bar: { url: "https://bar" } },
      }),
      "/proj/b/.mcp.json": JSON.stringify({
        mcpServers: { baz: { command: "y" } },
      }),
    });

    const result = await discoverClaudeProjectServers();
    expect(result).toEqual([
      { project: "/proj/a", servers: ["bar", "foo"] },
      { project: "/proj/b", servers: ["baz"] },
    ]);
  });

  it("honors exclude", async () => {
    mockFs({
      [`${FAKE_HOME}/.claude.json`]: JSON.stringify({
        projects: {
          "/proj/a": { mcpServers: { foo: {} } },
          "/proj/b": { mcpServers: { baz: {} } },
        },
      }),
    });
    const result = await discoverClaudeProjectServers({ exclude: "/proj/b" });
    expect(result.map((p) => p.project)).toEqual(["/proj/a"]);
  });

  it("maps account connectors to Codex hints (known + brokered)", async () => {
    mockFs({
      [`${FAKE_HOME}/.claude.json`]: JSON.stringify({
        claudeAiMcpEverConnected: ["claude.ai Figma", "claude.ai Gmail"],
      }),
    });
    const connectors = await discoverAccountConnectors();

    const figma = connectors.find((c) => c.name === "claude.ai Figma")!;
    expect(figma.codexSnippet).toContain("[mcp_servers.figma]");
    expect(figma.codexSnippet).toContain("https://mcp.figma.com/mcp");

    const gmail = connectors.find((c) => c.name === "claude.ai Gmail")!;
    expect(gmail.codexSnippet).toBeNull();
    expect(gmail.note).toContain("claude.ai");
  });

  it("returns empty when there is no ~/.claude.json", async () => {
    mockFs({});
    expect(await discoverClaudeProjectServers()).toEqual([]);
    expect(await discoverAccountConnectors()).toEqual([]);
  });
});
