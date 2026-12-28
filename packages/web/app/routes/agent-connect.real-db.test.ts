// `braino connect` end to end against this web app: the command itself (the
// braino package), the routes it calls and a real Postgres (PGlite). Only the
// network is short-circuited, by handing each request to its route.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { connect } from "braino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import { loader as hookScript } from "./agents.braino-hook[.]mjs";
import { loader as connectPage } from "./agents.connect";
import { action as connectApi } from "./api.v1.workspaces.$workspaceHandle.connect[.]json";
import { action as device, loader as devicePage } from "./device";
import { action as mcp } from "./mcp";
import { loader as agentPage } from "./mcp-tokens";
import { loader as metadata } from "./oauth-metadata-authorization-server";
import { action as deviceAuthorization } from "./oauth.device-authorization";
import { action as register } from "./oauth.register";
import { action as revoke } from "./oauth.revoke";
import { action as token } from "./oauth.token";
import { loader as connectYourAgents } from "./workspace-agent";

const HOST = "https://knowledge.example";
const HOOK = readFileSync(new URL("../../../cli/src/hook.mjs", import.meta.url), "utf8");

let db: PGlite;
let restore: () => void;
let dirs: string[] = [];
let cookie: string;

beforeEach(async () => {
  process.env.DOCO_ENCRYPTION_KEY = "k".repeat(40);
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  const setup = await initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  cookie = createSessionCookie({ userId: setup.owner.id, stamp: setup.owner.stamp }).split(";")[0];
});
afterEach(() => {
  restore();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function dir(): string {
  const made = mkdtempSync(join(tmpdir(), "braino-connect-"));
  dirs.push(made);
  return made;
}

/** The network, as the command sees it: each request goes to its route. */
async function serve(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const path = new URL(request.url).pathname;
  if (path === "/oauth/register") return register({ request });
  if (path === "/oauth/device_authorization") return deviceAuthorization({ request });
  if (path === "/oauth/token") return token({ request });
  if (path === "/oauth/revoke") return revoke({ request });
  if (path === "/agents/braino-hook.mjs") return hookScript();
  const api = path.match(/^\/api\/v1\/workspaces\/([^/]+)\/connect\.json$/);
  if (api) return connectApi({ request, params: { workspaceHandle: api[1] } });
  return new Response("not found", { status: 404 });
}

/** The person, in the browser the command opened: they allow it. */
async function allow(verificationUri: string): Promise<void> {
  const userCode = new URL(verificationUri).searchParams.get("user_code") ?? "";
  const page = (await devicePage({
    request: new Request(verificationUri, { headers: { cookie } }),
  })) as { stage: string; clientName?: string };
  expect(page).toMatchObject({ stage: "approve", clientName: "Braino CLI" });
  const response = await device({
    request: new Request(`${HOST}/device`, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ user_code: userCode, decision: "allow" }),
    }),
  });
  expect(response.status).toBe(302);
}

async function rpc(bearer: string, method: string, params: unknown, agent?: string) {
  const response = await mcp({
    request: new Request(`${HOST}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        ...(agent ? { "x-braino-agent": agent } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  });
  return (await response.json()) as { result: Record<string, unknown> };
}

describe("braino connect against Open Braino", () => {
  it("signs in through the browser and sets up every agent in a team's project", async () => {
    await db.exec(`INSERT INTO authenticator_apps(user_id,secret) SELECT id,'test' FROM users;
      UPDATE users SET data='{"collectionSetup":{"step":"connect","run":"local","personal":false}}'`);
    const onboarding = () =>
      connectYourAgents({
        request: new Request(`${HOST}/workspaces/acme/agent?run=local`, { headers: { cookie } }),
        params: { workspaceHandle: "acme" },
      });
    expect((await onboarding()).connection).toBe("waiting");
    const home = dir();
    const project = dir();
    let approved: Promise<void> = Promise.resolve();
    const said: string[] = [];
    const result = await connect({
      workspace: "acme",
      host: HOST,
      cwd: project,
      home,
      env: { PATH: "" },
      fetchImpl: serve as typeof fetch,
      say: (line: string) => said.push(line),
      open: (url: string) => {
        approved = allow(url);
      },
      sleep: () => approved,
      run: () => true,
    });

    // Meta's workspace is a team's: the project, for every agent.
    expect(result.scope).toBe("project");
    expect(readFileSync(join(project, ".braino", "workspace"), "utf8")).toBe(
      `${HOST}/workspaces/acme\n`,
    );
    expect(readFileSync(join(project, ".braino", "hook.mjs"), "utf8")).toBe(HOOK);
    expect(JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8"))).toEqual({
      mcpServers: { braino: { type: "http", url: `${HOST}/mcp` } },
    });
    expect(said.join("\n")).toContain("for acme, for every agent");

    // Only the command has run. No agent has made a request yet.
    expect((await onboarding()).connection).toBe("computer");

    // The hook's token is the computer's, out of the project, and reads the workspace.
    const tokens = JSON.parse(readFileSync(join(home, ".braino", "hook-tokens.json"), "utf8"));
    expect(tokens.acme).toMatch(/^braino_at_/);
    const workspaces = await rpc(tokens.acme, "tools/call", {
      name: "braino_list_workspaces",
      arguments: {},
    });
    // MCP requires structuredContent to be an object: ChatGPT and Claude Code
    // reject a bare array, so the workspaces come under a name.
    expect(workspaces.result.structuredContent).toEqual({
      workspaces: [expect.objectContaining({ handle: "acme" })],
    });

    // The browser sign-in is forgotten once the token is made.
    const signIn = await db.query<{ revoked: boolean }>(
      `SELECT t.revoked FROM oauth_access_tokens t
         JOIN oauth_clients c ON c.client_id = t.client_id
        WHERE c.client_name = 'Braino CLI'`,
    );
    expect(signIn.rows).toEqual([{ revoked: true }]);

    // Connect your agents lists the computer, named for its hostname.
    const named = await db.query<{ token_name: string }>(
      "SELECT token_name FROM oauth_access_tokens WHERE NOT revoked",
    );
    expect(named.rows).toEqual([{ token_name: expect.stringMatching(/^braino connect · .+/) }]);
    const page = await onboarding();
    expect(page.connection).toBe("connected");
    expect(page.computers).toEqual([expect.objectContaining({ lastUsedAt: expect.any(String) })]);
  });

  it("tells an agent the hook hasn't briefed to tell its person, until it does", async () => {
    const owner = await db.query<{ id: string }>("SELECT id FROM users");
    const userId = owner.rows[0].id;
    const workspace = await db.query<{ id: string }>("SELECT id FROM workspaces");
    // Codex, signed in to the MCP server through OAuth.
    const { createMcpToken } = await import("@braino/host");
    const { accessToken } = await createMcpToken(db as unknown as PoolClient, {
      workspaceId: workspace.rows[0].id,
      userId,
      label: "Codex",
    });

    const before = await rpc(accessToken, "initialize", {});
    expect(before.result.instructions).toContain("Braino's hook hasn't briefed Codex");
    expect(before.result.instructions).toContain(`${HOST}/agents/connect?run=local`);

    // The hook briefs Codex over MCP, naming its agent.
    const brief = await rpc(
      accessToken,
      "tools/call",
      { name: "braino_brief", arguments: { about: "Start the session" } },
      "codex",
    );
    expect(brief.result.isError).toBeUndefined();
    const after = await rpc(accessToken, "initialize", {});
    expect(after.result.instructions ?? "").not.toContain("hook hasn't briefed");
  });

  it("serves the hook, announces the device grant, and brings people to the one command", async () => {
    const script = await hookScript();
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toBe(HOOK);

    const meta = (await (
      await metadata({ request: new Request(`${HOST}/.well-known/oauth-authorization-server`) })
    ).json()) as Record<string, unknown>;
    expect(meta).toMatchObject({
      device_authorization_endpoint: `${HOST}/oauth/device_authorization`,
      revocation_endpoint: `${HOST}/oauth/revoke`,
      grant_types_supported: expect.arrayContaining([
        "urn:ietf:params:oauth:grant-type:device_code",
      ]),
    });

    // The hook and the MCP server's note send people to the workspace's
    // Connect your agents page, keeping which kind of agent they run.
    const sent = await connectPage({
      request: new Request(`${HOST}/agents/connect?run=local`),
    });
    expect(sent.headers.get("location")).toBe("/workspaces/acme/agent?run=local");
    const connect = await connectYourAgents({
      request: new Request(`${HOST}/workspaces/acme/agent?run=local`, { headers: { cookie } }),
      params: { workspaceHandle: "acme" },
    });
    expect(connect).toMatchObject({
      handle: "acme",
      run: "local",
      mcp: `${HOST}/mcp`,
      team: true,
      setup: expect.stringContaining("acme-agents-chats"),
    });
    const page = await agentPage({
      request: new Request(`${HOST}/mcp-tokens`, { headers: { cookie } }),
    });
    expect(page).toMatchObject({
      command: `npx braino connect acme --host ${HOST}`,
      endpoint: `${HOST}/mcp`,
      team: true,
    });
  });

  it("refuses to connect a workspace the sign-in doesn't reach", async () => {
    const response = await connectApi({
      request: new Request(`${HOST}/api/v1/workspaces/acme/connect.json`, { method: "POST" }),
      params: { workspaceHandle: "acme" },
    });
    expect(response.status).toBe(401);
    const { createMcpToken } = await import("@braino/host");
    const owner = await db.query<{ id: string }>("SELECT id FROM users");
    const workspace = await db.query<{ id: string }>("SELECT id FROM workspaces");
    const { accessToken } = await createMcpToken(db as unknown as PoolClient, {
      workspaceId: workspace.rows[0].id,
      userId: owner.rows[0].id,
      label: "laptop",
    });
    const elsewhere = await connectApi({
      request: new Request(`${HOST}/api/v1/workspaces/other/connect.json`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}` },
      }),
      params: { workspaceHandle: "other" },
    });
    expect(elsewhere.status).toBe(404);
  });
});
