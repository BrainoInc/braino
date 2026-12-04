// The files a team's project holds for Braino, as Braino's pull request
// offers them: worked out from what the repository holds, without a disk.
import { describe, expect, it } from "vitest";
import { projectFiles } from "../src/agents.mjs";

const url = "https://braino.dev/workspaces/acme";
const mcp = "https://braino.dev/mcp";

describe("projectFiles", () => {
  it("offers every agent's settings, the workspace and the hook script to an empty repository", () => {
    const { files, skipped } = projectFiles({
      url,
      mcp,
      hookScript: "// hook\n",
      read: () => null,
    });
    expect(skipped).toEqual([]);
    expect(files.map((file) => file.path).sort()).toEqual([
      ".braino/hook.mjs",
      ".braino/workspace",
      ".claude/settings.json",
      ".codex/config.toml",
      ".codex/hooks.json",
      ".cursor/hooks.json",
      ".cursor/mcp.json",
      ".gemini/settings.json",
      ".github/hooks/braino.json",
      ".mcp.json",
      ".vscode/mcp.json",
    ]);
  });

  it("keeps what the repository's files say, offers nothing that is already there, and leaves files it can't read alone", () => {
    const first = projectFiles({ url, mcp, hookScript: "// hook\n", read: () => null }).files;
    const held = new Map(first.map((file) => [file.path, file.text]));
    held.set(".vscode/mcp.json", "{ // a comment\n}");
    held.set(".mcp.json", JSON.stringify({ mcpServers: { other: { url: "x" } } }));
    const { files, skipped } = projectFiles({
      url,
      mcp,
      hookScript: "// hook\n",
      read: (path) => held.get(path) ?? null,
    });
    expect(files.map((file) => file.path)).toEqual([".mcp.json"]);
    expect(JSON.parse(files[0].text).mcpServers).toEqual({
      other: { url: "x" },
      braino: { type: "http", url: mcp },
    });
    expect(skipped).toEqual([
      {
        agent: "VS Code",
        path: ".vscode/mcp.json",
        reason: ".vscode/mcp.json isn't plain JSON, so Braino left it alone",
        add: `${JSON.stringify({ servers: { braino: { type: "http", url: mcp } } }, null, 2)}\n`,
      },
    ]);
  });
});
