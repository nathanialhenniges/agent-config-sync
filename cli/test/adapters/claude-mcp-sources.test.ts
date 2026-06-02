import mockFs from "mock-fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const FAKE_HOME = "/home-x";
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => FAKE_HOME };
});

import type { AdapterConfig } from "@src/adapters/base.js";
import { ClaudeCodeAdapter } from "@src/adapters/claude-code.js";

describe("ClaudeCodeAdapter — extra MCP sources", () => {
  afterEach(() => mockFs.restore());

  it("user scope merges top-level mcpServers + ~/.claude/mcp.json", async () => {
    mockFs({
      [`${FAKE_HOME}/.claude.json`]: JSON.stringify({
        mcpServers: { supabase: { url: "https://s" } },
      }),
      [`${FAKE_HOME}/.claude/mcp.json`]: JSON.stringify({
        mcpServers: { linear: { command: "npx", args: ["-y", "@linear/mcp"] } },
      }),
    });

    const adapter = new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir: FAKE_HOME,
      level: "user",
    } as AdapterConfig);

    const names = (await adapter.readMCPServers()).map((s) => s.name).sort();
    expect(names).toEqual(["linear", "supabase"]);
  });

  it("project scope merges .mcp.json + .claude/settings.json + local-scope", async () => {
    const baseDir = "/proj";
    mockFs({
      [`${FAKE_HOME}/.claude.json`]: JSON.stringify({
        projects: { [baseDir]: { mcpServers: { localOne: { command: "x" } } } },
      }),
      [`${baseDir}/.mcp.json`]: JSON.stringify({
        mcpServers: { shared: { command: "y" } },
      }),
      [`${baseDir}/.claude/settings.json`]: JSON.stringify({
        mcpServers: { figma: { url: "https://mcp.figma.com/mcp" } },
      }),
    });

    const adapter = new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir,
      level: "project",
    } as AdapterConfig);

    const names = (await adapter.readMCPServers()).map((s) => s.name).sort();
    // figma (settings.json) is the key win — previously invisible
    expect(names).toEqual(["figma", "localOne", "shared"]);
  });
});
