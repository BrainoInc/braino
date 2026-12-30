import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
// The hook is a dependency-free script shared by every supported agent client.
import { main, resolveConfig } from "../src/hook.mjs";

describe("Open Braino hook transport", () => {
  it("uses the hosted origin when no workspace or host has been configured", () => {
    const cwd = mkdtempSync(join(tmpdir(), "braino-default-"));
    try {
      expect(resolveConfig({ BRAINO_HOME: cwd }, cwd).origin).toBe("https://braino.xyz");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  afterEach(() => vi.unstubAllGlobals());

  it("falls back to the instance MCP brief when hosted HTTP hook routes are absent", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "open-braino-hook-"));
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url === "https://meta.braino.dev/mcp") {
          return Response.json({
            jsonrpc: "2.0",
            id: "braino-hook",
            result: {
              content: [{ type: "text", text: "Meta brief: keep the instance siloed." }],
              structuredContent: { brief_id: "brief_meta" },
            },
          });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const output = await main(
      JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: "meta-hook-test",
        cwd,
        prompt: "Reconfigure the project hook",
      }),
      {
        ...process.env,
        BRAINO_ORIGIN: "https://meta.braino.dev",
        BRAINO_TOKEN: "braino_at_meta",
        BRAINO_WORKSPACE: "meta-braino",
        CLAUDE_PROJECT_DIR: cwd,
      },
      cwd,
    );

    expect(JSON.parse(output ?? "null")).toMatchObject({
      hookSpecificOutput: {
        additionalContext: expect.stringContaining("Meta brief: keep the instance siloed."),
      },
    });
    const mcp = calls.find((call) => call.url === "https://meta.braino.dev/mcp");
    expect(mcp?.init?.method).toBe("POST");
    // The hook names its agent, so Braino records that it briefed it.
    expect(mcp?.init?.headers).toMatchObject({
      Authorization: "Bearer braino_at_meta",
      "x-braino-agent": "claude-code",
    });
    expect(JSON.parse(String(mcp?.init?.body))).toMatchObject({
      method: "tools/call",
      params: {
        name: "braino_brief",
        arguments: { about: "Reconfigure the project hook" },
      },
    });
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe("this repository's own hook", () => {
  it("is the hook the braino package ships, as `braino connect` saves it", () => {
    const shipped = readFileSync(new URL("../src/hook.mjs", import.meta.url), "utf8");
    const own = readFileSync(new URL("../../../.braino/hook.mjs", import.meta.url), "utf8");
    expect(own).toBe(shipped);
  });
});
