import { describe, it, expect } from "vitest";
import type { MCPServer } from "@src/types/models.js";
import {
  validateMCPServer,
  partitionValidMCPServers,
} from "@src/utils/mcp-schema.js";

function server(partial: Partial<MCPServer>): MCPServer {
  return { name: "x", type: "stdio", hash: "", ...partial };
}

describe("validateMCPServer", () => {
  it("accepts a well-formed stdio server", () => {
    expect(
      validateMCPServer(server({ type: "stdio", command: "npx" })),
    ).toEqual([]);
  });

  it("rejects a stdio server with no command", () => {
    const problems = validateMCPServer(server({ type: "stdio" }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toMatch(/stdio.*command/i);
  });

  it("rejects a stdio server with a blank command", () => {
    expect(
      validateMCPServer(server({ type: "stdio", command: "   " })).length,
    ).toBe(1);
  });

  it("accepts a well-formed http server", () => {
    expect(
      validateMCPServer(server({ type: "http", url: "https://x" })),
    ).toEqual([]);
  });

  it("rejects an http server with no url", () => {
    const problems = validateMCPServer(server({ type: "http" }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toMatch(/http.*url/i);
  });

  it("accepts a well-formed sse server", () => {
    expect(
      validateMCPServer(server({ type: "sse", url: "https://x/sse" })),
    ).toEqual([]);
  });

  it("rejects an sse server with no url", () => {
    const problems = validateMCPServer(server({ type: "sse" }));
    expect(problems.length).toBe(1);
    expect(problems[0]).toMatch(/sse.*url/i);
  });

  it("accepts an oauth server with a url", () => {
    expect(
      validateMCPServer(server({ type: "oauth", url: "https://x" })),
    ).toEqual([]);
  });

  it("rejects an oauth server with no url", () => {
    expect(validateMCPServer(server({ type: "oauth" })).length).toBe(1);
  });

  it("flags an oauth auth block missing a client_id", () => {
    const problems = validateMCPServer(
      server({
        type: "oauth",
        url: "https://x",
        auth: { client_id: "", client_secret: "s" },
      }),
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toMatch(/client_id/i);
  });

  it("rejects a server with an empty name", () => {
    expect(validateMCPServer(server({ name: "", command: "npx" })).length).toBe(
      1,
    );
  });
});

describe("partitionValidMCPServers", () => {
  it("separates valid from invalid, preserving order", () => {
    const servers = [
      server({ name: "good", type: "stdio", command: "npx" }),
      server({ name: "bad", type: "stdio" }),
      server({ name: "remote", type: "http", url: "https://y" }),
    ];

    const { valid, invalid } = partitionValidMCPServers(servers);

    expect(valid.map((s) => s.name)).toEqual(["good", "remote"]);
    expect(invalid).toHaveLength(1);
    expect(invalid[0]!.server.name).toBe("bad");
    expect(invalid[0]!.problems[0]).toMatch(/command/i);
  });

  it("returns everything valid when all servers are well-formed", () => {
    const servers = [server({ name: "a", command: "x" })];
    const { valid, invalid } = partitionValidMCPServers(servers);
    expect(valid).toHaveLength(1);
    expect(invalid).toHaveLength(0);
  });
});
