import mockFs from "mock-fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterConfig } from "@src/adapters/base.js";
import { ClaudeCodeAdapter } from "@src/adapters/claude-code.js";

// Use a fake home so mock-fs never has to replace the real home dir (which
// contains the project/cwd itself and would break module loading).
const FAKE_HOME = "/home-test";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => FAKE_HOME };
});

const baseDir = "/test-project";

function projectAdapter() {
  const config: AdapterConfig = {
    tool: "claude-code",
    baseDir,
    level: "project",
  };
  return new ClaudeCodeAdapter(config);
}

describe("ClaudeCodeAdapter local-scope MCP merge", () => {
  afterEach(() => mockFs.restore());

  it("merges project .mcp.json with local-scope servers from ~/.claude.json", async () => {
    mockFs({
      [baseDir]: {
        ".mcp.json": JSON.stringify({
          mcpServers: { proj: { url: "https://proj.example/mcp" } },
        }),
      },
      [FAKE_HOME]: {
        ".claude.json": JSON.stringify({
          projects: {
            [baseDir]: {
              mcpServers: { local: { command: "npx", args: ["local-mcp"] } },
            },
            "/some/other/project": {
              mcpServers: { unrelated: { command: "nope" } },
            },
          },
        }),
      },
    });

    const servers = await projectAdapter().readMCPServers();
    const names = servers.map((s) => s.name).sort();

    // includes this project's .mcp.json + its local-scope server,
    // but NOT another project's servers
    expect(names).toEqual(["local", "proj"]);
    expect(servers.find((s) => s.name === "local")?.command).toBe("npx");
  });

  it("primary .mcp.json wins on name conflict with local scope", async () => {
    mockFs({
      [baseDir]: {
        ".mcp.json": JSON.stringify({
          mcpServers: { linear: { url: "https://project.linear/mcp" } },
        }),
      },
      [FAKE_HOME]: {
        ".claude.json": JSON.stringify({
          projects: {
            [baseDir]: {
              mcpServers: { linear: { url: "https://local.linear/mcp" } },
            },
          },
        }),
      },
    });

    const servers = await projectAdapter().readMCPServers();
    expect(servers).toHaveLength(1);
    expect(servers[0]!.url).toBe("https://project.linear/mcp");
  });

  it("works when there is no ~/.claude.json (primary only)", async () => {
    mockFs({
      [baseDir]: {
        ".mcp.json": JSON.stringify({
          mcpServers: { proj: { command: "x" } },
        }),
      },
    });

    const servers = await projectAdapter().readMCPServers();
    expect(servers.map((s) => s.name)).toEqual(["proj"]);
  });

  it("user level does NOT pull in per-project local-scope servers", async () => {
    mockFs({
      [FAKE_HOME]: {
        ".claude.json": JSON.stringify({
          mcpServers: { userScoped: { command: "u" } },
          projects: {
            [baseDir]: { mcpServers: { projectLocal: { command: "p" } } },
          },
        }),
      },
    });

    const userAdapter = new ClaudeCodeAdapter({
      tool: "claude-code",
      baseDir: FAKE_HOME,
      level: "user",
    });
    const servers = await userAdapter.readMCPServers();
    expect(servers.map((s) => s.name)).toEqual(["userScoped"]);
  });
});
