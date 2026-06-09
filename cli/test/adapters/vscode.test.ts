import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VSCodeAdapter } from "@src/adapters/vscode.js";
import type { MCPServer } from "@src/types/models.js";

describe("VSCodeAdapter", () => {
  let adapter: VSCodeAdapter;

  beforeEach(() => {
    mockFs({
      "/project": {
        ".vscode": {
          "mcp.json": JSON.stringify({
            inputs: [{ type: "promptString", id: "token", description: "Tok" }],
            servers: { existing: { type: "stdio", command: "existing-cmd" } },
          }),
        },
      },
    });
    adapter = new VSCodeAdapter({
      tool: "vscode",
      baseDir: "/project",
      level: "project",
    });
  });

  afterEach(() => mockFs.restore());

  it("declares mcp-only capabilities", () => {
    const caps = adapter.getCapabilities();
    expect(caps.mcp).toBe(true);
    expect(caps.instructions).toBe(false);
    expect(caps.skills).toBe(false);
  });

  describe("readMCPServers", () => {
    it("reads from the `servers` key (not mcpServers)", async () => {
      const servers = await adapter.readMCPServers();
      expect(servers).toHaveLength(1);
      expect(servers[0]!.name).toBe("existing");
      expect(servers[0]!.command).toBe("existing-cmd");
    });

    it("normalizes ${env:VAR} -> ${VAR} on read", async () => {
      mockFs({
        "/p": {
          ".vscode": {
            "mcp.json": JSON.stringify({
              servers: {
                s: { type: "stdio", command: "x", env: { TOKEN: "${env:GH}" } },
              },
            }),
          },
        },
      });
      const a = new VSCodeAdapter({
        tool: "vscode",
        baseDir: "/p",
        level: "project",
      });
      const servers = await a.readMCPServers();
      expect(servers[0]!.env!.TOKEN).toBe("${GH}");
    });
  });

  describe("writeMCPServers", () => {
    it("writes under `servers`, preserves `inputs`, and emits ${env:VAR}", async () => {
      const servers: MCPServer[] = [
        {
          name: "new",
          type: "stdio",
          command: "node",
          env: { TOKEN: "${GH}" },
          hash: "h",
        },
      ];
      const res = await adapter.writeMCPServers(servers);
      expect(res.success).toBe(true);

      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers).toBeDefined();
      expect(raw.mcpServers).toBeUndefined(); // VS Code uses `servers`, NOT mcpServers
      expect(raw.servers.existing).toBeDefined(); // other server preserved
      expect(raw.servers.new.type).toBe("stdio");
      expect(raw.servers.new.env.TOKEN).toBe("${env:GH}"); // env-var transformed
      expect(raw.inputs).toBeDefined(); // top-level inputs preserved
      expect(raw.inputs[0].id).toBe("token");
    });

    it("writes http servers with a url + type", async () => {
      const servers: MCPServer[] = [
        { name: "r", type: "http", url: "https://x/mcp", hash: "h" },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.r.type).toBe("http");
      expect(raw.servers.r.url).toBe("https://x/mcp");
    });

    it("preserves sse as a distinct transport (no collapse to http)", async () => {
      const servers: MCPServer[] = [
        { name: "stream", type: "sse", url: "https://x/sse", hash: "h" },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.stream.type).toBe("sse");
      expect(raw.servers.stream.url).toBe("https://x/sse");

      // round-trips: reading it back yields type "sse", not "http"
      const back = await adapter.readMCPServers();
      expect(back.find((s) => s.name === "stream")!.type).toBe("sse");
    });

    it("carries unknown fields through write -> read losslessly", async () => {
      const servers: MCPServer[] = [
        {
          name: "kept",
          type: "stdio",
          command: "node",
          extra: { gallery: true, dev: { watch: "src" } },
          extraFrom: "vscode",
          hash: "h",
        },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.kept.gallery).toBe(true);
      expect(raw.servers.kept.dev).toEqual({ watch: "src" });

      const back = await adapter.readMCPServers();
      const kept = back.find((s) => s.name === "kept")!;
      expect(kept.extra).toEqual({
        gallery: true,
        dev: { watch: "src" },
      });
      // read tags origin with this adapter's tool
      expect(kept.extraFrom).toBe("vscode");
    });

    it("tags `extraFrom` on read when extra is present", async () => {
      mockFs({
        "/p2": {
          ".vscode": {
            "mcp.json": JSON.stringify({
              servers: { s: { type: "stdio", command: "x", trust: true } },
            }),
          },
        },
      });
      const a = new VSCodeAdapter({
        tool: "vscode",
        baseDir: "/p2",
        level: "project",
      });
      const servers = await a.readMCPServers();
      expect(servers[0]!.extra).toEqual({ trust: true });
      expect(servers[0]!.extraFrom).toBe("vscode");
    });

    it("emits `extra` when it came from THIS tool (same-tool round-trip)", async () => {
      const servers: MCPServer[] = [
        {
          name: "same",
          type: "stdio",
          command: "node",
          extra: { gallery: true },
          extraFrom: "vscode",
          hash: "h",
        },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.same.gallery).toBe(true);
    });

    it("does NOT emit `extra` that came from a DIFFERENT tool (leak closed)", async () => {
      const servers: MCPServer[] = [
        {
          name: "leaky",
          type: "stdio",
          command: "node",
          // captured from Gemini — VS Code must not write Gemini's keys
          extra: { trust: true, includeTools: ["x"] },
          extraFrom: "gemini",
          hash: "h",
        },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.leaky.command).toBe("node");
      expect(raw.servers.leaky.trust).toBeUndefined();
      expect(raw.servers.leaky.includeTools).toBeUndefined();
    });
  });

  describe("deleteMCPServer", () => {
    it("removes a server but keeps inputs", async () => {
      await adapter.deleteMCPServer("existing");
      const raw = JSON.parse(
        await readFile("/project/.vscode/mcp.json", "utf-8"),
      );
      expect(raw.servers.existing).toBeUndefined();
      expect(raw.inputs).toBeDefined();
    });
  });
});
