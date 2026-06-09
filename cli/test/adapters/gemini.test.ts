import { readFile } from "node:fs/promises";
import mockFs from "mock-fs";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { GeminiAdapter } from "@src/adapters/gemini.js";
import type { MCPServer } from "@src/types/models.js";

describe("GeminiAdapter", () => {
  let adapter: GeminiAdapter;

  beforeEach(() => {
    mockFs({
      "/project": {
        ".gemini": {
          "settings.json": JSON.stringify({
            theme: "GitHub",
            mcpServers: {
              existing: { command: "existing-cmd", args: ["--x"] },
            },
          }),
        },
        "GEMINI.md": "# Existing\n",
      },
      "/empty": {},
    });
    adapter = new GeminiAdapter({
      tool: "gemini",
      baseDir: "/project",
      level: "project",
    });
  });

  afterEach(() => mockFs.restore());

  it("declares mcp + instructions capabilities only", () => {
    const caps = adapter.getCapabilities();
    expect(caps.mcp).toBe(true);
    expect(caps.instructions).toBe(true);
    expect(caps.skills).toBe(false);
    expect(caps.agents).toBe(false);
    expect(caps.commands).toBe(false);
  });

  it("uses GEMINI.md + .gemini/settings.json as detection markers", () => {
    expect(adapter.getDetectionPaths()).toEqual([
      "GEMINI.md",
      ".gemini/settings.json",
    ]);
  });

  describe("readMCPServers", () => {
    it("reads servers from the mcpServers key", async () => {
      const servers = await adapter.readMCPServers();
      expect(servers).toHaveLength(1);
      expect(servers[0]!.name).toBe("existing");
      expect(servers[0]!.command).toBe("existing-cmd");
    });

    it("maps Gemini's httpUrl to an http server url", async () => {
      mockFs({
        "/p": {
          ".gemini": {
            "settings.json": JSON.stringify({
              mcpServers: { remote: { httpUrl: "https://x/mcp" } },
            }),
          },
        },
      });
      const a = new GeminiAdapter({
        tool: "gemini",
        baseDir: "/p",
        level: "project",
      });
      const servers = await a.readMCPServers();
      expect(servers[0]!.type).toBe("http");
      expect(servers[0]!.url).toBe("https://x/mcp");
    });

    it("maps Gemini's bare `url` to an sse server (not http)", async () => {
      mockFs({
        "/p": {
          ".gemini": {
            "settings.json": JSON.stringify({
              mcpServers: { stream: { url: "https://x/sse", trust: true } },
            }),
          },
        },
      });
      const a = new GeminiAdapter({
        tool: "gemini",
        baseDir: "/p",
        level: "project",
      });
      const servers = await a.readMCPServers();
      expect(servers[0]!.type).toBe("sse");
      expect(servers[0]!.url).toBe("https://x/sse");
      // unknown field carried through + tagged with origin tool
      expect(servers[0]!.extra).toEqual({ trust: true });
      expect(servers[0]!.extraFrom).toBe("gemini");
    });
  });

  describe("writeMCPServers", () => {
    it("writes under mcpServers and preserves other settings + servers", async () => {
      const servers: MCPServer[] = [
        {
          name: "new",
          type: "stdio",
          command: "node",
          args: ["s.js"],
          env: { TOKEN: "${GH_TOKEN}" },
          hash: "h",
        },
      ];
      const res = await adapter.writeMCPServers(servers);
      expect(res.success).toBe(true);

      const raw = JSON.parse(
        await readFile("/project/.gemini/settings.json", "utf-8"),
      );
      expect(raw.theme).toBe("GitHub"); // unrelated setting preserved
      expect(raw.mcpServers.existing).toBeDefined(); // other server preserved
      expect(raw.mcpServers.new.command).toBe("node");
      expect(raw.mcpServers.new.env.TOKEN).toBe("${GH_TOKEN}"); // ${VAR} passthrough
    });

    it("emits httpUrl for http servers", async () => {
      const servers: MCPServer[] = [
        { name: "r", type: "http", url: "https://x/mcp", hash: "h" },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.gemini/settings.json", "utf-8"),
      );
      expect(raw.mcpServers.r.httpUrl).toBe("https://x/mcp");
    });

    it("emits `url` (not httpUrl) for sse servers and carries same-tool extra through", async () => {
      const servers: MCPServer[] = [
        {
          name: "stream",
          type: "sse",
          url: "https://x/sse",
          extra: { trust: true },
          extraFrom: "gemini",
          hash: "h",
        },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.gemini/settings.json", "utf-8"),
      );
      expect(raw.mcpServers.stream.url).toBe("https://x/sse");
      expect(raw.mcpServers.stream.httpUrl).toBeUndefined();
      expect(raw.mcpServers.stream.trust).toBe(true);
    });

    it("does NOT emit `extra` that came from a DIFFERENT tool (leak closed)", async () => {
      const servers: MCPServer[] = [
        {
          name: "leaky",
          type: "stdio",
          command: "node",
          // captured from VS Code — Gemini must not write VS Code's keys
          extra: { gallery: true, dev: { watch: "src" } },
          extraFrom: "vscode",
          hash: "h",
        },
      ];
      await adapter.writeMCPServers(servers);
      const raw = JSON.parse(
        await readFile("/project/.gemini/settings.json", "utf-8"),
      );
      expect(raw.mcpServers.leaky.command).toBe("node");
      expect(raw.mcpServers.leaky.gallery).toBeUndefined();
      expect(raw.mcpServers.leaky.dev).toBeUndefined();
    });

    it("preserves the target's own existing keys while gating source extra", async () => {
      mockFs({
        "/pre": {
          ".gemini": {
            "settings.json": JSON.stringify({
              mcpServers: {
                srv: { command: "old", trust: true, timeout: 9000 },
              },
            }),
          },
        },
      });
      const a = new GeminiAdapter({
        tool: "gemini",
        baseDir: "/pre",
        level: "project",
      });
      // Source server's extra came from a different tool -> must not be written,
      // but the target's pre-existing `trust`/`timeout` keys are preserved.
      await a.writeMCPServers([
        {
          name: "srv",
          type: "stdio",
          command: "new",
          extra: { gallery: true },
          extraFrom: "vscode",
          hash: "h",
        },
      ]);
      const raw = JSON.parse(
        await readFile("/pre/.gemini/settings.json", "utf-8"),
      );
      expect(raw.mcpServers.srv.command).toBe("new");
      expect(raw.mcpServers.srv.trust).toBe(true); // target's own key preserved
      expect(raw.mcpServers.srv.timeout).toBe(9000); // target's own key preserved
      expect(raw.mcpServers.srv.gallery).toBeUndefined(); // cross-tool extra blocked
    });
  });

  describe("deleteMCPServer", () => {
    it("removes a server", async () => {
      await adapter.deleteMCPServer("existing");
      const raw = JSON.parse(
        await readFile("/project/.gemini/settings.json", "utf-8"),
      );
      expect(raw.mcpServers.existing).toBeUndefined();
    });
  });

  describe("instructions", () => {
    it("reads GEMINI.md", async () => {
      expect(await adapter.readInstructions()).toBe("# Existing\n");
    });

    it("writes GEMINI.md directly", async () => {
      const r = await adapter.writeInstructions("# New rules");
      expect(r.written).toContain("/project/GEMINI.md");
      expect(await readFile("/project/GEMINI.md", "utf-8")).toBe(
        "# New rules\n",
      );
    });
  });
});
