import { describe, it, expect } from "vitest";
import type { MCPServer } from "@src/types/models.js";
import { inferMCPType, populateCommonMCPFields } from "@src/utils/mcp-utils.js";

describe("inferMCPType", () => {
  it("honors an explicit, valid transport declaration", () => {
    expect(inferMCPType({ type: "sse", url: "https://x" })).toBe("sse");
    expect(inferMCPType({ type: "http", url: "https://x" })).toBe("http");
    expect(inferMCPType({ type: "stdio", command: "npx" })).toBe("stdio");
  });

  it("falls back to heuristics when no valid type is declared", () => {
    expect(inferMCPType({ command: "npx" })).toBe("stdio");
    expect(inferMCPType({ url: "https://x" })).toBe("http");
    expect(inferMCPType({ auth: {} })).toBe("oauth");
    expect(inferMCPType({})).toBe("stdio");
  });

  it("ignores an unrecognized type and uses heuristics", () => {
    expect(inferMCPType({ type: "weird", command: "npx" })).toBe("stdio");
  });

  it("lets an explicit type win over an auth block (http, not oauth)", () => {
    // A server declaring `type: "http"` while also carrying an `auth` block is
    // http — the explicit transport wins over the oauth heuristic.
    expect(inferMCPType({ type: "http", url: "https://x", auth: {} })).toBe(
      "http",
    );
  });
});

describe("populateCommonMCPFields", () => {
  function base(): MCPServer {
    return { name: "x", type: "stdio", hash: "" };
  }

  it("captures unknown fields into `extra`", () => {
    const server = base();
    populateCommonMCPFields(server, {
      command: "npx",
      args: ["-y", "pkg"],
      trust: true,
      timeout: 5000,
    });
    expect(server.command).toBe("npx");
    expect(server.extra).toEqual({ trust: true, timeout: 5000 });
  });

  it("never captures reserved fields into `extra`", () => {
    const server = base();
    populateCommonMCPFields(server, {
      type: "stdio",
      command: "npx",
      args: [],
      env: { A: "1" },
      url: "u",
      headers: { H: "v" },
      auth: { client_id: "c" },
    });
    expect(server.extra).toBeUndefined();
  });

  it("keeps adapter-consumed keys out of `extra`", () => {
    const server: MCPServer = { name: "x", type: "http", hash: "" };
    populateCommonMCPFields(server, { httpUrl: "https://x", trust: true }, [
      "httpUrl",
    ]);
    expect(server.extra).toEqual({ trust: true });
  });

  it("leaves `extra` unset when there is nothing unknown", () => {
    const server = base();
    populateCommonMCPFields(server, { command: "npx" });
    expect(server.extra).toBeUndefined();
  });

  it("tags `extraFrom` with the owner tool when `extra` is captured", () => {
    const server = base();
    populateCommonMCPFields(
      server,
      { command: "npx", trust: true },
      [],
      "gemini",
    );
    expect(server.extra).toEqual({ trust: true });
    expect(server.extraFrom).toBe("gemini");
  });

  it("leaves `extraFrom` unset when `extra` is empty even if owner given", () => {
    const server = base();
    populateCommonMCPFields(server, { command: "npx" }, [], "gemini");
    expect(server.extra).toBeUndefined();
    expect(server.extraFrom).toBeUndefined();
  });
});
