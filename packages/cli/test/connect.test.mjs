// `braino connect` as a person runs it: a stub Braino answers the sign-in and
// connect.json, and the command sets up the agents a temporary home holds.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect, main, parseArgs } from "../src/connect.mjs";

let server;
let host;
let personal = false;
let requests = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, authorization: req.headers.authorization, body });
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/oauth/register") return json(201, { client_id: "client_cli" });
    if (req.url === "/oauth/device_authorization") {
      return json(200, {
        device_code: "dev_1",
        user_code: "WXYZ-1234",
        verification_uri: `${host}/device`,
        verification_uri_complete: `${host}/device?user_code=WXYZ-1234`,
        interval: 1,
        expires_in: 60,
      });
    }
    if (req.url === "/oauth/token") {
      const polls = requests.filter((r) => r.path === "/oauth/token").length;
      return polls < 2
        ? json(400, { error: "authorization_pending" })
        : json(200, { access_token: "braino_at_1", refresh_token: "braino_rt_1" });
    }
    if (req.url === "/oauth/revoke") return json(200, {});
    if (req.url === "/api/v1/workspaces/acme/connect.json") {
      if (req.headers.authorization !== "Bearer braino_at_1")
        return json(401, { error: "Sign in" });
      return json(200, {
        workspace: "acme",
        url: `${host}/workspaces/acme`,
        personal,
        mcp: `${host}/mcp`,
        hook_script: `${host}/agents/braino-hook.mjs`,
        hook_token: "braino_ht_mac",
      });
    }
    if (req.url === "/agents/braino-hook.mjs") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end("// the hook\n");
    }
    json(404, { error: "not_found" });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  host = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => server.close());

let home;
let project;
let lines;
let opened;
let ran;

beforeEach(() => {
  requests = [];
  personal = false;
  home = mkdtempSync(join(tmpdir(), "braino-cli-home-"));
  for (const dir of [".claude", ".codex", ".cursor"]) mkdirSync(join(home, dir));
  project = mkdtempSync(join(tmpdir(), "braino-cli-project-"));
  execFileSync("git", ["init", "-q"], { cwd: project });
  mkdirSync(join(project, "src"));
  lines = [];
  opened = [];
  ran = [];
});

const run = (extra = {}) =>
  connect({
    workspace: "acme",
    host,
    cwd: join(project, "src"),
    home,
    env: { PATH: "" },
    platform: "linux",
    say: (line) => lines.push(line),
    open: (url) => opened.push(url),
    sleep: async () => {},
    run: (command, args) => {
      ran.push([command, ...args].join(" "));
      return true;
    },
    ...extra,
  });

const json = (path) => JSON.parse(readFileSync(path, "utf8"));

describe("braino connect", () => {
  it("reads the workspace and the host from its arguments", () => {
    expect(parseArgs(["connect", "acme"])).toEqual({
      command: "connect",
      workspace: "acme",
      host: "https://braino.dev",
      browser: true,
    });
    expect(parseArgs(["connect", "acme", "--no-browser"])).toMatchObject({ browser: false });
    expect(parseArgs(["connect", "acme", "--host", "http://localhost:5180/"])).toMatchObject({
      host: "http://localhost:5180",
    });
  });

  it("explains itself without a workspace", async () => {
    const said = [];
    expect(await main([], { say: (line) => said.push(line) })).toBe(1);
    expect(said.join("\n")).toContain("Usage: braino connect <workspace>");
  });

  it.each(["../bin/braino.mjs", "../src/hook.mjs"])(
    "gives slower addresses time to connect before the first request from %s",
    (script) => {
      const args = script.endsWith("braino.mjs") ? ["connect", "acme", "--host", host] : [];
      // Observe each executable in its own process, without contacting a real Braino.
      const probe = join(home, "network.cjs");
      writeFileSync(
        probe,
        `const net = require("node:net");
         net.setDefaultAutoSelectFamilyAttemptTimeout(Number(process.env.ATTEMPT_MS));
         global.fetch = () => {
           console.log(net.getDefaultAutoSelectFamilyAttemptTimeout());
           process.exit(0);
         };`,
      );
      const run = (ms) =>
        execFileSync(
          process.execPath,
          ["--require", probe, fileURLToPath(new URL(script, import.meta.url)), ...args],
          {
            cwd: project,
            env: {
              HOME: home,
              ATTEMPT_MS: String(ms),
              BRAINO_ORIGIN: host,
              BRAINO_TOKEN: "test",
              BRAINO_WORKSPACE: "acme",
            },
            input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "Test" }),
            encoding: "utf8",
          },
        ).trim();
      expect(run(250)).toBe("3000");
      expect(run(5000)).toBe("5000");
    },
  );

  it("identifies a failed connection without printing credentials or repeating the request", async () => {
    const said = [];
    let attempts = 0;
    const code = await main(["connect", "acme", "--host", "https://acme.braino.space"], {
      home,
      cwd: project,
      say: (line) => said.push(line),
      fetchImpl: async () => {
        attempts++;
        throw new TypeError("fetch failed", {
          cause: { code: "ETIMEDOUT", message: "sensitive details" },
        });
      },
    });
    expect(code).toBe(1);
    expect(attempts).toBe(1);
    expect(said.at(-1)).toContain("acme.braino.space");
    expect(said.at(-1)).toContain("ETIMEDOUT");
    expect(said.at(-1)).not.toContain("sensitive details");
  });

  it("signs in once, and sets up a team's project, in files the team commits", async () => {
    const result = await run();
    expect(opened).toEqual([`${host}/device?user_code=WXYZ-1234`]);
    expect(requests.find((r) => r.path.endsWith("/connect.json"))?.authorization).toBe(
      "Bearer braino_at_1",
    );
    // The sign-in's own tokens are revoked: the hook keeps its hook token.
    expect(requests.filter((r) => r.path === "/oauth/revoke")).toHaveLength(2);
    expect(json(join(home, ".braino", "hook-tokens.json"))).toEqual({ acme: "braino_ht_mac" });
    expect(statSync(join(home, ".braino", "hook-tokens.json")).mode & 0o777).toBe(0o600);

    expect(result.scope).toBe("project");
    expect(readFileSync(join(project, ".braino", "workspace"), "utf8")).toBe(
      `${host}/workspaces/acme\n`,
    );
    expect(readFileSync(join(project, ".braino", "hook.mjs"), "utf8")).toBe("// the hook\n");
    expect(json(join(project, ".mcp.json"))).toEqual({
      mcpServers: { braino: { type: "http", url: `${host}/mcp` } },
    });
    const claude = json(join(project, ".claude", "settings.json"));
    expect(claude.permissions.allow).toEqual(["mcp__braino"]);
    expect(claude.enabledMcpjsonServers).toEqual(["braino"]);
    expect(claude.hooks.UserPromptSubmit).toEqual([
      { hooks: [{ type: "command", command: "node .braino/hook.mjs", timeout: 15 }] },
    ]);
    expect(readFileSync(join(project, ".codex", "config.toml"), "utf8")).toBe(
      `[mcp_servers.braino]\nurl = "${host}/mcp"\n`,
    );
    expect(json(join(project, ".codex", "hooks.json")).hooks.SessionStart).toHaveLength(1);
    expect(json(join(project, ".cursor", "mcp.json"))).toEqual({
      mcpServers: { braino: { url: `${host}/mcp` } },
    });
    expect(json(join(project, ".cursor", "hooks.json")).hooks.stop).toEqual([
      { command: "node .braino/hook.mjs cursor", timeout: 15 },
    ]);
    // Nothing in the person's own settings.
    expect(() => readFileSync(join(home, ".claude", "settings.json"))).toThrow();
    expect(lines.join("\n")).toContain("Commit .braino");
    // A project outside the home folder is named by its own path.
    expect(lines).toContain(`Setting up Braino in ${result.root} for acme, for every agent:`);
    // Mutay, 2026-12-03: a teammate may use an agent this computer hasn't, so
    // a team's project gets every agent's settings, as Braino's pull request
    // offers them, not only the agents found here (none of Gemini CLI or VS
    // Code is on this computer).
    expect(json(join(project, ".gemini", "settings.json")).mcpServers.braino).toEqual({
      httpUrl: `${host}/mcp`,
    });
    expect(json(join(project, ".vscode", "mcp.json")).servers.braino.url).toBe(`${host}/mcp`);
    expect(json(join(project, ".github", "hooks", "braino.json")).hooks.sessionStart).toHaveLength(
      1,
    );
    // Codex reads a project's settings only once the project is trusted.
    expect(lines.join("\n")).toContain("trust this project in Codex, then Braino's hooks");
    expect(lines.join("\n")).toContain("Start a new chat in this project");
  });

  it("says what is set up already, and asks for a commit only when something changed", async () => {
    await run();
    lines = [];
    await run();
    expect(lines.filter((line) => line.includes("already set up"))).toHaveLength(5);
    expect(lines.join("\n")).not.toContain("Braino added");
    expect(lines.join("\n")).not.toContain("Commit");
    expect(lines.join("\n")).toContain("Nothing to change");
    expect(lines.join("\n")).toContain("Start a new chat in this project");
  });

  it("asks for no commit in a folder that isn't a git checkout", async () => {
    const folder = mkdtempSync(join(tmpdir(), "braino-cli-folder-"));
    await run({ cwd: folder });
    expect(lines.join("\n")).not.toContain("Commit");
    rmSync(folder, { recursive: true, force: true });
  });

  it("leaves a file it can't read alone, and says what to add to it by hand", async () => {
    mkdirSync(join(project, ".vscode"));
    const mine = '{\n  // our docs server\n  "servers": {}\n}\n';
    writeFileSync(join(project, ".vscode", "mcp.json"), mine);
    await run();
    expect(readFileSync(join(project, ".vscode", "mcp.json"), "utf8")).toBe(mine);
    const said = lines.join("\n");
    expect(said).toContain(
      ".vscode/mcp.json isn't plain JSON, so Braino left it alone. Add this to it yourself:",
    );
    expect(said).toContain(`"url": "${host}/mcp"`);
    // The agent's other file is set up all the same.
    expect(json(join(project, ".github", "hooks", "braino.json")).hooks.agentStop).toHaveLength(1);
  });

  it("asks nothing the second time, keeps what the files held, and adds nothing twice", async () => {
    await run();
    const settings = join(project, ".claude", "settings.json");
    const mine = json(settings);
    mine.permissions.allow.push("Bash(ls:*)");
    mine.hooks.Stop = [{ hooks: [{ type: "command", command: "echo done" }] }];
    writeFileSync(settings, JSON.stringify(mine));
    writeFileSync(join(project, ".codex", "config.toml"), 'model = "gpt-5"\n');
    requests = [];

    const other = mkdtempSync(join(tmpdir(), "braino-cli-other-"));
    await run();
    expect(requests.map((r) => r.path)).toEqual(["/agents/braino-hook.mjs"]);
    const after = json(settings);
    expect(after.permissions.allow).toEqual(["mcp__braino", "Bash(ls:*)"]);
    expect(after.hooks.Stop).toEqual(mine.hooks.Stop);
    expect(after.hooks.UserPromptSubmit).toHaveLength(1);
    expect(readFileSync(join(project, ".codex", "config.toml"), "utf8")).toBe(
      `model = "gpt-5"\n\n[mcp_servers.braino]\nurl = "${host}/mcp"\n`,
    );
    rmSync(other, { recursive: true, force: true });
  });

  it("sets up a personal workspace for every project, in the person's own settings", async () => {
    personal = true;
    const result = await run({ env: { PATH: "" } });
    expect(result.scope).toBe("user");
    const own = join(home, ".braino");
    expect(readFileSync(join(own, "workspace"), "utf8")).toBe(`${host}/workspaces/acme\n`);
    expect(readFileSync(join(own, "hook.mjs"), "utf8")).toBe("// the hook\n");
    const command = `node ${JSON.stringify(join(own, "hook.mjs"))}`;
    expect(json(join(home, ".claude", "settings.json")).hooks.SessionStart).toEqual([
      { hooks: [{ type: "command", command, timeout: 15 }] },
    ]);
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toContain(
      "[mcp_servers.braino]",
    );
    expect(json(join(home, ".cursor", "hooks.json")).hooks.sessionStart).toEqual([
      { command: `${command} cursor`, timeout: 15 },
    ]);
    // Nothing in the project.
    expect(() => readFileSync(join(project, ".braino", "workspace"))).toThrow();
  });

  it("adds Braino to Claude Code's own servers only when they don't name it", async () => {
    personal = true;
    const bin = mkdtempSync(join(tmpdir(), "braino-cli-bin-"));
    writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    await run({ env: { PATH: bin } });
    expect(ran).toEqual([`claude mcp add --scope user --transport http braino ${host}/mcp`]);
    ran = [];
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { braino: { type: "http", url: `${host}/mcp` } } }),
    );
    await run({ env: { PATH: bin } });
    expect(ran).toEqual([]);
    rmSync(bin, { recursive: true, force: true });
  });

  it("changes nothing when the person doesn't allow it", async () => {
    const said = [];
    const code = await main(["connect", "acme", "--host", host], {
      home,
      cwd: project,
      say: (line) => said.push(line),
      open: () => {},
      sleep: async () => {},
      fetchImpl: async (url, init) =>
        String(url).endsWith("/oauth/token")
          ? new Response(JSON.stringify({ error: "access_denied" }), { status: 400 })
          : fetch(url, init),
    });
    expect(code).toBe(1);
    expect(said.at(-1)).toContain("You didn't allow Braino on this computer");
    expect(() => readFileSync(join(project, ".braino", "workspace"))).toThrow();
  });

  it("says plainly when the code expired before the person allowed it", async () => {
    const said = [];
    const code = await main(["connect", "acme", "--host", host], {
      home,
      cwd: project,
      say: (line) => said.push(line),
      open: () => {},
      sleep: async () => {},
      fetchImpl: async (url, init) =>
        String(url).endsWith("/oauth/token")
          ? new Response(
              JSON.stringify({
                error: "expired_token",
                error_description: "the device code expired",
              }),
              { status: 400 },
            )
          : fetch(url, init),
    });
    expect(code).toBe(1);
    expect(said.at(-1)).toBe("\nThe sign-in timed out, so nothing changed. Run the command again.");
    expect(() => readFileSync(join(project, ".braino", "workspace"))).toThrow();
  });
});
