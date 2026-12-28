// Exercise first run against Postgres, with only the remote catalog, mail and models offline.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import {
  COMPUTER_LABEL_PREFIX,
  createMcpToken,
  initializeSingleWorkspace,
  isPersonalWorkspace,
} from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { RouterContextProvider, createStaticHandler } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { handleMcpMessage } from "../lib/mcp-server";
import { createSessionCookie } from "../lib/session.server";
import { loader as root } from "../root";
import { loader as records, action as saveRecord } from "./$collectionHandle";
import { loader as home } from "./_index";
import { loader as addCollection } from "./collections.add";
import { action as sourceAction } from "./integrations";
import { loader as finishOAuth } from "./integrations.oauth";
import { action as mcp } from "./mcp";
import { action, loader } from "./onboarding";
import { middleware } from "./workspace-pages";
const mocks = vi.hoisted(() => ({ ready: true, complete: vi.fn(), email: vi.fn(), send: vi.fn() }));
vi.mock("@braino/host/model-plugins", async (original) => ({
  ...(await original<typeof import("@braino/host/model-plugins")>()),
  getWorkspaceModelPluginReadiness: async () => ({ ready: mocks.ready }),
}));
vi.mock("@braino/host", async (original) => ({
  ...(await original<typeof import("@braino/host")>()),
  resolveWorkspaceEmailPlugin: mocks.email,
  resolveWorkspaceChatProvider: async () => ({ complete: mocks.complete }),
}));
vi.mock("@braino/host/marketplace", async (original) => {
  const actual = await original<typeof import("@braino/host/marketplace")>();
  return {
    ...actual,
    collectionAppNeeds: async () => ({
      pluginId: "braino.fireflies",
      secrets: [{ name: "api_key", label: "API key", required: true }],
      settings: [],
    }),
    collectionCatalog: async () => ({
      releases: [
        ...actual.BUILT_IN_COLLECTIONS,
        ...actual.collectionReleases([
          {
            id: "braino.meetings",
            name: "Fireflies",
            publisher: "Braino",
            description: "Recorded meetings.",
            keywords: ["meetings"],
            records: [{ name: "Meeting", nodeType: "reference", description: "One meeting." }],
            fillsFrom: {
              app: "Fireflies",
              pluginId: "braino.fireflies",
              map: { meeting: "Meeting" },
            },
            listing: {
              support: "official",
              categories: ["Meetings"],
              sourceUrl: "https://example.test",
              documentationUrl: "https://example.test/docs",
            },
          },
        ]),
      ],
      marketplaceUnavailable: true,
    }),
  };
});
const origin = "https://test.example";
let db: PGlite;
let restore: () => void;
let cookie: string;
let ownerId: string;
const request = (fields?: Record<string, string>, picks: string[] = []) => {
  const body = new URLSearchParams(fields);
  for (const value of picks)
    body.append(fields?.intent === "communication" ? "communication" : "collection", value);
  return new Request(`${origin}/onboarding`, {
    headers: { cookie, origin },
    ...(fields ? { method: "POST", body } : {}),
  });
};
const page = (path: string) => new Request(new URL(path, origin), { headers: { cookie } });
const enter = (path = "/") => home({ request: page(path) }).catch((e) => e);
const navigate = (path: string) => root({ request: page(path) }).catch((e) => e);
const location = (r: unknown) => (r instanceof Response ? r.headers.get("location") : null);
beforeEach(async () => {
  vi.stubEnv("DOCO_ENCRYPTION_KEY", "k".repeat(40));
  vi.stubEnv("BRAINO_PLUGIN_HOST_URL", "http://localhost:9999");
  vi.stubEnv("BRAINO_PLUGIN_HOST_API_TOKEN", "x".repeat(64));
  mocks.ready = true;
  mocks.email.mockReset().mockResolvedValue(null);
  mocks.send.mockReset();
  mocks.complete.mockReset().mockRejectedValue(new Error("offline"));
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  const { owner } = await initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerName: "Alex",
    ownerUsername: "alex",
    ownerPasswordHash: "scrypt$salt$key",
  });
  ownerId = owner.id;
  cookie = createSessionCookie({ userId: owner.id, stamp: owner.stamp }).split(";")[0] ?? "";
  await db.query("INSERT INTO authenticator_apps (user_id, secret, last_step) VALUES ($1,'x',0)", [
    ownerId,
  ]);
});
afterEach(() => {
  restore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const visit = async () => loader({ request: request() });
const post = async (intent: string, fields: Record<string, string> = {}, picks: string[] = []) =>
  action({ request: request({ intent, ...fields }, picks) }).catch((e) => e);
async function start(
  audience: string,
  communication = ["Slack"],
  answer = "Track GitHub issues and use Notion",
) {
  expect(await visit()).toMatchObject({ step: "agent" });
  await connect(audience, answer);
  if (audience === "team") await post("communication", {}, communication);
}
async function connect(
  audience: string,
  answer = "My work",
  tools?: { name: string; use: string }[],
) {
  await post("agent", { run: "local" });
  await post("audience", { audience });
  expect((await propose(answer, "acme", ownerId, tools)).isError).toBeUndefined();
  await post("continue");
  expect(await visit()).toMatchObject({
    step: audience === "team" ? "communication" : "collections",
  });
}
async function workspaceId() {
  return (await db.query<{ id: string }>("SELECT id FROM workspaces")).rows[0].id;
}
async function personalWorkspace() {
  return isPersonalWorkspace(db as unknown as PoolClient, await workspaceId());
}
async function propose(
  summary: unknown,
  workspace = "acme",
  userId = ownerId,
  tools: unknown = [{ name: "Notes", use: "Plan my work" }],
  approved = true,
) {
  const response = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "braino_propose_setup",
        arguments: {
          workspace,
          summary,
          tools,
          ...(approved && { approved_for_agents_chats: true }),
        },
      },
    },
    { userId, workspaceId: await workspaceId(), role: "owner", label: "Test agent" },
  );
  return (response as { result: { isError?: boolean; structuredContent?: unknown } }).result;
}
async function chatLogs() {
  return (
    await db.query<{ id: string; prose: string; extra: unknown; created_by: string }>(
      `SELECT n.id,n.prose,n.extra,n.created_by FROM nodes n JOIN collections c ON c.id=n.collection_id
     WHERE c.data->>'template_handle'='agents-chats' AND n.node_type='log'`,
    )
  ).rows;
}
describe("collection onboarding", () => {
  it("keeps the owner on agent selection if a stale form submits Cloud", async () => {
    expect(location(await post("agent", { run: "cloud" }))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "agent" });
  });

  it("resumes an old Cloud selection at the agent picker without losing the team step", async () => {
    await db.query(
      `UPDATE users SET data='{"collectionSetup":{"step":"connect","run":"cloud","personal":false}}'`,
    );
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent");
    await post("skip", { from: "connect" });
    expect(await visit()).toMatchObject({ step: "communication", personal: false });
  });

  it("records one approved tool list in Agents chats and recommends from the same list", async () => {
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    const tools = [
      { name: "GitHub", use: "Review changes" },
      { name: "Slack", use: "Collect feedback" },
    ];
    const goal = "An optional goal for recommendations only";
    const send = () => propose(goal, "acme", ownerId, tools);
    expect((await propose(goal, "acme", ownerId, tools, false)).isError).toBe(true);
    expect((await propose(goal, "acme", "not-the-owner", tools)).isError).toBe(true);
    expect(await chatLogs()).toEqual([]);
    const result = await send();
    expect(result.isError).toBeUndefined();
    expect((await send()).isError).toBe(true);
    const logs = await chatLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      created_by: ownerId,
      extra: { verb: "chatted", outputs: { tools } },
    });
    expect(result.structuredContent).toMatchObject({
      log_id: logs[0]?.id,
      message: expect.stringContaining("Choose Continue in Braino"),
    });
    expect(JSON.stringify(logs)).not.toContain(goal);
    for (const { name, use } of tools) {
      expect(logs[0]?.prose).toContain(name);
      expect(logs[0]?.prose).toContain(use);
    }
    expect(mocks.complete).not.toHaveBeenCalled();
    await post("continue");
    expect(await visit()).toMatchObject({ step: "communication", communication: ["Slack"] });
    expect(JSON.stringify(await visit())).not.toContain(goal);
    await post("communication", {}, ["Slack"]);
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.complete.mock.calls)).toContain(goal);
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.slack", ...github]),
    });
    expect(await chatLogs()).toEqual(logs);
  });
  it("rolls back a proposal when Agents chats cannot be written and permits retry", async () => {
    await post("agent", { run: "personal" });
    await post("audience", { audience: "personal" });
    const send = () => propose(undefined, "acme", ownerId, [{ name: "Notes", use: "Write plans" }]);
    await db.exec(
      "ALTER TABLE nodes ADD CONSTRAINT reject_test_log CHECK (node_type <> 'log') NOT VALID",
    );
    expect((await send()).isError).toBe(true);
    expect(await chatLogs()).toEqual([]);
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=personal");
    await db.exec("ALTER TABLE nodes DROP CONSTRAINT reject_test_log");
    expect((await send()).isError).toBeUndefined();
    expect(await chatLogs()).toHaveLength(1);
    await post("continue");
    expect(await visit()).toMatchObject({ step: "collections" });
  });
  it("keeps the existing personal workspace personal when skipping a restarted guide", async () => {
    await db.query(`UPDATE users SET data='{"personalUse":true}'`);
    await post("start");
    await post("skip", { from: "agent" });
    expect(await visit()).toMatchObject({ step: "collections", personal: true, selected: [] });
    await post("collections");
    await post("apps");
    expect(await personalWorkspace()).toBe(true);
  });
  it("keeps a linked computer on the connection page until the agent writes", async () => {
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    await createMcpToken(db as unknown as PoolClient, {
      userId: ownerId,
      workspaceId: await workspaceId(),
      label: `${COMPUTER_LABEL_PREFIX}Laptop`,
    });
    await db.query("UPDATE oauth_access_tokens SET revoked=true");
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    await db.query("UPDATE oauth_access_tokens SET revoked=false");
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    for (const path of ["/oauth/authorize", "/device"])
      expect(location(await navigate(path))).toBeNull();
    expect(location(await navigate("/admin"))).toBe("/onboarding");
    expect(await chatLogs()).toEqual([]);
    const tools = [{ name: "GitHub", use: "Review changes" }];
    expect((await propose("Review changes", "acme", ownerId, tools)).isError).toBeUndefined();
    await post("continue");
    expect(await visit()).toMatchObject({ step: "communication", communication: [] });
    expect(await chatLogs()).toHaveLength(1);
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("rejects Continue after a key, an OAuth grant or a summary without a write, and still allows Skip", async () => {
    await post("agent", { run: "local" });
    await post("audience", { audience: "personal" });
    await createMcpToken(db as unknown as PoolClient, {
      userId: ownerId,
      workspaceId: await workspaceId(),
      label: "Test",
    });
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    await db.query("UPDATE oauth_access_tokens SET resource=$1,scope='braino:mcp'", [
      `${origin}/mcp`,
    ]);
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    expect((await propose("Only private goals", "acme", ownerId, [])).isError).toBe(true);
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    expect(await chatLogs()).toEqual([]);
    await post("skip", { from: "connect" });
    expect(await visit()).toMatchObject({ step: "collections", selected: [] });
  });
  it.each(["agent", "audience", "connect"])(
    "lets a team skip %s and then skip communication without an agent or model call",
    async (from) => {
      if (from !== "agent") await post("agent", { run: "personal" });
      if (from === "connect") await post("audience", { audience: "team" });
      await post("skip", { from });
      expect(await visit()).toMatchObject({
        step: "communication",
        personal: false,
        communication: [],
      });
      expect((await propose("Late draft")).isError).toBe(true);
      await post("skip", { from }); // A repeated click must not also skip communication.
      expect(await visit()).toMatchObject({ step: "communication" });
      await post("skip", { from: "communication" });
      const p = await visit();
      expect(p).toMatchObject({ step: "collections", selected: [] });
      expect(p).not.toHaveProperty("answer");
      expect(p).not.toHaveProperty("tools");
      expect(mocks.complete).not.toHaveBeenCalled();
      expect((await db.query("SELECT 1 FROM oauth_access_tokens")).rows).toHaveLength(0);
      await post("change");
      expect(await visit()).toMatchObject({ step: "collections" });
      await post("collections");
      await post("apps");
      await post("finish");
      expect(await enter()).toMatchObject({ screen: "dashboard" });
    },
  );
  it("uses a managed team's channels for recommendations when the owner skips agent selection", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    await db.query(`UPDATE users SET data='{"collectionSetup":{"step":"agent","personal":false}}'`);
    await post("skip", { from: "agent" });
    expect(await visit()).toMatchObject({ step: "communication", communication: [] });
    await post("communication", {}, ["Slack"]);
    expect(await visit()).toMatchObject({ step: "collections", selected: ["braino.slack"] });
    await post("channels");
    expect(await visit()).toMatchObject({ step: "communication", communication: ["Slack"] });
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(await chatLogs()).toEqual([]);
  });
  it("discards a skipped team draft before asking for channels", async () => {
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    const tools = [{ name: "Slack", use: "Read feedback" }];
    expect((await propose("Review pull requests", "acme", ownerId, tools)).isError).toBeUndefined();
    await post("skip", { from: "connect" });
    expect(await visit()).toMatchObject({ step: "communication", communication: [] });
    await post("communication", {}, ["Fireflies"]);
    expect(await visit()).toMatchObject({ step: "collections", selected: ["braino.meetings"] });
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("prefills channels from the agent and honors deselection even when the model suggests Slack", async () => {
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    const tools = [
      { name: "GitHub", use: "Review changes" },
      { name: "Slack", use: "Triage feedback" },
    ];
    for (const bad of [
      null,
      {},
      [{}],
      [{ name: "Slack", use: " " }],
      tools.concat(tools),
      [{ name: "x".repeat(81), use: "read" }],
    ]) {
      expect((await propose(undefined, "acme", ownerId, bad)).isError).toBe(true);
    }
    expect((await propose(undefined, "acme", ownerId, tools)).isError).toBeUndefined();
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    expect((await propose("Overwrite")).isError).toBe(true);
    await post("continue");
    expect(await visit()).toMatchObject({ step: "communication", communication: ["Slack"] });
    expect(mocks.complete).not.toHaveBeenCalled();
    mocks.complete.mockResolvedValue({
      content: JSON.stringify({ ids: ["braino.slack"], development: "none" }),
    });
    await post("uses", { tool: "Notion", usage: "Collect feedback" });
    expect(await visit()).toMatchObject({ step: "communication" });
    await post("communication", { answer: "Injected", tool: "Notion" }, ["Fireflies"]);
    const result = await visit();
    expect(result).toMatchObject({ step: "collections", selected: ["braino.meetings", ...github] });
    expect(JSON.stringify(mocks.complete.mock.calls)).toContain("Review changes");
    expect(JSON.stringify(mocks.complete.mock.calls)).not.toContain("Injected");
    await post("channels");
    expect(await visit()).toMatchObject({ step: "communication", communication: ["Fireflies"] });
    await post("communication", {}, ["Slack"]);
    expect(await visit()).toMatchObject({ selected: ["braino.slack", ...github] });
  });
  it("waits through MCP initialization and uses the approved list directly for personal accounts", async () => {
    await post("agent", { run: "personal" });
    await post("audience", { audience: "personal" });
    const { accessToken } = await createMcpToken(db as unknown as PoolClient, {
      userId: ownerId,
      workspaceId: await workspaceId(),
      label: "Test",
    });
    await mcp({
      request: new Request(`${origin}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      }),
    });
    await post("continue");
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=personal");
    const tools = [{ name: "Slack", use: "Feedback" }];
    expect((await propose(undefined, "acme", ownerId, tools)).isError).toBeUndefined();
    await post("continue");
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.slack"]),
    });
    expect(mocks.complete).toHaveBeenCalledOnce();
  });
  it("offers the draft at agent connection only while this owner is waiting for one", async () => {
    const workspace = await workspaceId();
    const instructions = async (userId = ownerId) => {
      const response = await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { userId, workspaceId: workspace, role: "owner", label: "Codex" },
        { origin },
      );
      return (response as { result: { instructions?: string } }).result.instructions ?? "";
    };
    expect(await instructions()).not.toContain("braino_propose_setup");
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    const pending = await instructions();
    expect(pending).toContain("start by listing the tools and their uses");
    expect(pending).toContain("Skip it for unrelated work");
    expect(pending).toContain("what they do with each");
    expect(pending).toContain("standing rules");
    expect(pending).toContain("every day at 10pm");
    expect(pending).toContain("acme's Agents chats");
    expect(pending.indexOf("braino_propose_setup")).toBeLessThan(
      pending.indexOf("every day at 10pm"),
    );
    expect(pending).toContain("approved_for_agents_chats");
    expect(pending).toContain("anyone who can read Agents chats");
    expect(pending).not.toContain("saying you're connected");
    expect(pending).toContain('braino_propose_setup with workspace "acme"');
    expect(pending).toContain("explicit approval");
    expect(pending).toContain("hook hasn't briefed");
    expect(await instructions("someone-else")).not.toContain("braino_propose_setup");
    expect(
      (await propose("I plan lessons.", "acme", ownerId, [{ name: "Notion", use: "Plan lessons" }]))
        .isError,
    ).toBeUndefined();
    expect(await chatLogs()).toHaveLength(1);
    const done = await instructions();
    expect(done).not.toContain("braino_propose_setup");
    expect(done).not.toContain("Notion");
    expect(done).not.toContain("every day at 10pm");
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("uses the approved agent list for a single recommendation before explicit selection", async () => {
    expect(await visit()).toMatchObject({ step: "agent", personal: null });
    expect((await propose("Before opting in")).isError).toBe(true);
    await post("agent", { run: "local" });
    expect(await visit()).toMatchObject({ step: "audience", run: "local" });
    await post("audience", { audience: "personal" });
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=local");
    expect(await personalWorkspace()).toBe(true);
    for (const path of [
      "/workspaces/acme/agent",
      "/oauth/authorize",
      "/device",
      "/agents",
      "/mcp-tokens",
    ]) {
      expect(location(await navigate(path))).toBeNull();
    }
    expect(location(await navigate("/admin"))).toBe("/onboarding");
    const tools = [{ name: "GitHub", use: "Track issues" }];
    for (const summary of ["", "x".repeat(501), null, 123])
      expect((await propose(summary, "acme", ownerId, tools)).isError).toBe(true);
    expect((await propose("Not mine", "elsewhere", ownerId, tools)).isError).toBe(true);
    expect((await propose("Not mine", "acme", "another", tools)).isError).toBe(true);
    expect((await propose("  GitHub issues  ", "acme", ownerId, tools)).isError).toBeUndefined();
    expect(mocks.complete).not.toHaveBeenCalled();
    mocks.complete.mockResolvedValue({
      content: JSON.stringify({ ids: ["braino.notion", "braino.product-decisions"] }),
    });
    await post("continue");
    expect((await propose("Overwrite")).isError).toBe(true);
    const selected = await visit();
    if (selected.step !== "collections") throw Error("Expected collections");
    expect(mocks.complete).toHaveBeenCalledOnce();
    const [system, user] = mocks.complete.mock.calls[0][0].messages;
    expect(system.content).toContain("Only suggest an app if the owner says they use it");
    expect(JSON.parse(user.content).answer).toContain("GitHub issues");
    expect(selected.selected).toEqual(["braino.documents", ...github, "braino.notion"]);
    expect(selected.included.filter((n) => n === "Decisions")).toHaveLength(1);
    expect(selected.collections.some((c) => c.id.endsWith("decisions"))).toBe(false);
    expect((await db.query("SELECT id FROM collections")).rows).toHaveLength(6);
    await post("collections", {}, ["braino.notion"]);
    expect((await db.query("SELECT id FROM collections")).rows).toHaveLength(7);
    await post("apps");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect((await propose("Finished")).isError).toBe(true);
    expect(JSON.stringify((await db.query("select data from users")).rows)).not.toContain("Notion");
  });
  it("does not guess a meeting service from generic work when the model is offline", async () => {
    await post("agent", { run: "personal" });
    await post("audience", { audience: "personal" });
    await propose("Plan projects and meetings");
    await post("continue");
    const result = await visit();
    if (result.step !== "collections") throw Error("Expected collections");
    expect(result.collections.some((c) => c.id === "braino.meetings")).toBe(true);
    expect(result.selected).not.toContain("braino.meetings");
  });
  it.each([
    ["I use AI agents to write proposals", ["braino.documents"]],
    ["Track model evaluations and AI evals", ["braino.documents", "braino.evals"]],
  ])("distinguishes using AI from evaluating it offline (%s)", async (answer, selected) => {
    await start("personal", [], answer);
    expect(await visit()).toMatchObject({ selected });
  });
  it("discards a submitted draft if the owner skips before Continue", async () => {
    await db.query(`UPDATE users SET data='{"collectionSetup":{"step":"agent","personal":true}}'`);
    await post("agent", { run: "personal" });
    expect(location(await visit().catch((e) => e))).toBe("/workspaces/acme/agent?run=personal");
    await propose("Customer feedback", "acme", ownerId, [{ name: "Slack", use: "Read feedback" }]);
    await post("skip", { from: "connect" });
    expect(await visit()).toMatchObject({ step: "collections", personal: true, selected: [] });
    expect((await propose("Late")).isError).toBe(true);
    expect(mocks.complete).not.toHaveBeenCalled();
    await post("collections");
    await post("apps");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
  });
  it.each(["1", "0"])(
    "guides only a new owner after models are ready (managed=%s)",
    async (managed) => {
      vi.stubEnv("BRAINO_MANAGED_PROVIDERS", managed);
      expect(location(await enter())).toBe("/onboarding");
      await db.query("UPDATE users SET data='{}'");
      expect(await enter()).toMatchObject({ screen: "dashboard" });
      expect(await navigate("/admin")).toMatchObject({ onboarding: false, isOwner: true });
    },
  );

  it("keeps the current step across deep links, stale skip forms and out-of-order actions", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    mocks.ready = false;
    for (const path of [
      "/admin",
      "/collaborators",
      "/search?q=test",
      "/acme-agents-chats",
      "/workspaces/acme/agent",
    ]) {
      expect(location(await navigate(path))).toBe("/onboarding");
    }
    expect(await navigate("/onboarding")).toMatchObject({ onboarding: true });
    expect(location(await navigate("/secure-account"))).toBeNull();
    for (const intent of ["skip", "apps", "finish"]) {
      expect(location(await post(intent))).toBe("/onboarding");
      expect(await visit()).toMatchObject({ step: "agent" });
    }
    await start("personal");
    expect(location(await post("skip"))).toBe("/onboarding");
    expect(location(await enter("/?view=workspace"))).toBe("/onboarding");
    expect(await visit()).toMatchObject({
      step: "collections",
      personal: true,
    });
    expect((await db.query("SELECT * FROM workspace_onboarding")).rows).toHaveLength(0);
    expect(location(await navigate("/collections/add/braino.notion"))).toBeNull();
    await post("collections");
    expect(location(await navigate("/integrations/github-app"))).toBeNull();
    expect(location(await post("skip"))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "apps" });
  });

  it.each(["GET", "POST"])(
    "guards a standalone workspace %s before its handler runs",
    async (method) => {
      const handle = vi.fn(() => new Response("workspace"));
      const router = createStaticHandler([
        { middleware, children: [{ path: "admin", loader: handle, action: handle }] },
      ]);
      const req = new Request(page("/admin"), { method });
      const response = await router.queryRoute(req, {
        requestContext: new RouterContextProvider(),
        generateMiddlewareResponse: (query) => query(req),
      });
      expect(location(response)).toBe("/onboarding");
      expect(handle).not.toHaveBeenCalled();
    },
  );

  it("preserves self-hosted model setup before the required questions", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "0");
    mocks.ready = false;
    expect(location(await navigate("/admin/defaults"))).toBeNull();
    expect(location(await navigate("/admin/defaults/chat"))).toBeNull();
    expect(location(await navigate("/search"))).toBe("/admin/defaults");
    mocks.ready = true;
    expect(location(await navigate("/search"))).toBe("/onboarding");
  });

  it("still guides invited writers through connecting and writing an agent note", async () => {
    await db.exec(`UPDATE workspace_users SET role='writer';
    INSERT INTO workspace_onboarding(workspace_id,user_id,joined_as) SELECT workspace_id,user_id,'invitee' FROM workspace_users;`);
    const connect = { screen: "agent", view: { pending: "mcp", workspaceHandle: "acme" } };
    expect(await enter()).toMatchObject(connect);
    expect(await enter("/?view=workspace&onboarding=done")).toMatchObject(connect);
    expect(location(await navigate("/admin"))).toBe("/");
    expect(location(await navigate("/acme-agents-chats"))).toBe("/");
    for (const path of [
      "/",
      "/workspaces/acme/agent?run=local",
      "/oauth/authorize",
      "/device",
      "/mcp-tokens",
    ]) {
      expect(await navigate(path)).toMatchObject({ onboarding: true });
    }
    await db.query(
      `INSERT INTO changesets(collection_id,actor,source)
      SELECT id,$1,'ui' FROM collections WHERE handle='acme-agents-chats'`,
      [ownerId],
    );
    await db.query(`INSERT INTO changesets(collection_id,actor,source)
      SELECT id,'another','mcp' FROM collections WHERE handle='acme-agents-chats'`);
    expect(await enter()).toMatchObject(connect);
    const {
      rows: [workspace],
    } = await db.query<{ id: string }>("select id from workspaces");
    await db.query("INSERT INTO query_events(actor,workspace_id,source) VALUES ($1,$2,'mcp')", [
      ownerId,
      workspace.id,
    ]);
    expect(await enter()).toMatchObject({
      screen: "agent",
      view: { pending: "agent", agentsChatsHandle: "acme-agents-chats" },
    });
    expect(location(await navigate("/search"))).toBe("/");
    const reply = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "braino_capture",
          arguments: {
            collection: "acme-agents-chats",
            type: "log",
            body: {
              prose: "Started using Braino",
              verb: "chatted",
              happened_at: "2026-12-18T00:00:00Z",
            },
          },
        },
      },
      { userId: ownerId, workspaceId: workspace.id, role: "owner", label: "Test agent" },
    );
    expect(reply).toMatchObject({ result: { structuredContent: expect.any(Object) } });
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(await navigate("/search")).toMatchObject({ onboarding: false });
  });
  it.each(["reader", "writer"])(
    "offers an invited %s a private draft on first MCP sign-in only",
    async (role) => {
      await db.query("UPDATE workspace_users SET role=$1", [role]);
      await db.query(`INSERT INTO workspace_onboarding (workspace_id,user_id,joined_as)
       SELECT workspace_id,user_id,'invitee' FROM workspace_users`);
      const workspace = await workspaceId();
      const token = () =>
        createMcpToken(db as unknown as PoolClient, {
          workspaceId: workspace,
          userId: ownerId,
          label: "Assistant",
        });
      const initialize = async ({ accessToken }: { accessToken: string }) => {
        const response = await mcp({
          request: new Request(`${origin}/mcp`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
          }),
        });
        return (await response.json()).result.instructions ?? "";
      };
      const connection = await token();
      const first = await initialize(connection);
      expect(first).toContain("what they do with each");
      expect(first).toContain("Keep the summary in this chat");
      expect(first).not.toContain("braino_propose_setup");
      expect(await initialize(connection)).not.toContain("Keep the summary in this chat");
      expect(await initialize(await token())).not.toContain("Keep the summary in this chat");
      expect(mocks.complete).not.toHaveBeenCalled();
    },
  );

  it("keeps a reader on agent setup until connected without requiring a write", async () => {
    await db.query("UPDATE workspace_users SET role='reader'");
    await db.query(`INSERT INTO workspace_onboarding (workspace_id,user_id,joined_as)
       SELECT workspace_id,user_id,'invitee' FROM workspace_users`);
    expect(await enter("/?view=workspace")).toMatchObject({
      screen: "agent",
      view: { joinedAs: "invitee", pending: "mcp" },
    });
    expect(location(await navigate("/search"))).toBe("/");
    await db.query(`INSERT INTO query_events(actor,workspace_id,source)
       SELECT user_id,workspace_id,'mcp' FROM workspace_users`);
    expect(await navigate("/search")).toMatchObject({ onboarding: false, isOwner: false });
    expect(await enter()).toMatchObject({ screen: "dashboard" });
  });

  it("authorizes the selected Slack import through the gateway and returns to onboarding", async () => {
    await start("team");
    await post("collections", {}, ["braino.slack"]);
    const setup = await visit();
    if (setup.step !== "apps") throw Error("Expected apps");
    const [slack] = setup.apps;
    expect(slack.provider).toBe("slack");
    if (slack.way.kind !== "keys") throw Error("Expected connector");
    const res = await post("connect", { collectionId: slack.way.collectionId, oauth: "slack" });
    const startUrl = new URL(location(res) ?? "");
    expect(startUrl.pathname).toBe("/v1/connections/slack/start");
    const pending = res.headers.get("set-cookie").split(";")[0];
    const callback = new URL("/integrations/oauth", origin);
    callback.searchParams.set("state", startUrl.searchParams.get("state") ?? "");
    callback.searchParams.set("code", "one-use-code");
    const grant = `brn_oauth_slack_${"a".repeat(43)}`;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/v1/connections/exchange") return Response.json({ provider: "slack", grant });
      if (path !== "/v1/connections/slack/request") throw Error("unexpected request");
      const { url: target } = JSON.parse(String(init.body));
      switch (new URL(target).pathname) {
        case "/api/auth.test":
          return Response.json({
            ok: true,
            team_id: "T123",
            team: "Test",
            url: "https://example.slack.com/",
          });
        case "/api/users.list":
          return Response.json({ ok: true, members: [] });
        case "/api/conversations.list":
          return Response.json({ ok: true, channels: [] });
        default:
          throw Error("unexpected call");
      }
    });
    const result = await finishOAuth({
      request: new Request(callback, { headers: { cookie: `${cookie}; ${pending}` } }),
    });
    expect(location(result)).toBe("/onboarding");
    expect(await visit()).toMatchObject({
      apps: [{ provider: "slack", connected: true, status: "synced" }],
    });
    expect(JSON.stringify(await visit())).not.toContain(grant);
  });

  it("connects the selected Notion collection through OAuth and revokes it on disconnect", async () => {
    await start("personal");
    await post("collections", {}, ["braino.notion"]);
    const {
      rows: [collection],
    } = await db.query<{ id: string }>("select id from collections where handle='acme-notion'");
    const res = await post("connect", { collectionId: collection.id, oauth: "notion" });
    const startUrl = new URL(location(res) ?? "");
    expect(startUrl.pathname).toBe("/v1/connections/notion/start");
    const pending = res.headers.get("set-cookie").split(";")[0];
    const callback = new URL("/integrations/oauth", origin);
    callback.searchParams.set("state", startUrl.searchParams.get("state") ?? "");
    callback.searchParams.set("code", "one-use-code");
    const grant = `brn_oauth_notion_${"a".repeat(43)}`;
    const send = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/exchange")) return Response.json({ provider: "notion", grant });
      if (path.endsWith("/revoke")) return Response.json({ ok: true });
      const { url: target } = JSON.parse(String(init.body));
      if (target.endsWith("/users/me"))
        return Response.json({ id: "bot", bot: { workspace_id: "team" } });
      if (target.endsWith("/search")) return Response.json({ results: [], has_more: false });
      throw Error("unexpected request");
    });
    vi.stubGlobal("fetch", send);
    const connected = await finishOAuth({
      request: new Request(callback, { headers: { cookie: `${cookie}; ${pending}` } }),
    });
    expect(location(connected)).toBe("/onboarding");
    expect(await visit()).toMatchObject({ apps: [{ connected: true, status: "synced" }] });
    const {
      rows: [connection],
    } = await db.query<{ id: string; collection_id: string; credential_sealed: string }>(
      "select * from connector_connections",
    );
    expect(connection.collection_id).toBe(collection.id);
    expect(connection.credential_sealed).not.toContain(grant);
    await sourceAction({
      request: request({
        intent: "disconnect_connector",
        connection_id: connection.id,
        provider: "notion",
      }),
    });
    expect(send.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/v1/connections/exchange",
      "/v1/connections/notion/request",
      "/v1/connections/notion/request",
      "/v1/connections/notion/revoke",
    ]);
    expect(new Headers(send.mock.lastCall?.[1].headers).get("authorization")).toBe(
      `Bearer ${grant}`,
    );
  });
  it("tracks connections from the actual collections and lets an owner defer them", async () => {
    await start("personal");
    await post("collections", {}, ["braino.notion"]);
    const page = await visit();
    expect(page).toMatchObject({
      step: "apps",
      apps: [{ app: "Notion", connected: false, way: { kind: "keys" } }],
    });
    const {
      rows: [c],
    } = await db.query<{ id: string }>("select id from collections where handle='acme-notion'");
    expect((await post("connect", { collectionId: "other" })).status).toBe(400);
    await db.query(
      `INSERT INTO connector_connections (id,workspace_id,provider,source_id,source_name,collection_id,created_by_user_id,last_synced_at)
    SELECT 'sample',workspace_id,'notion','n','sample',id,$1,now() FROM collections WHERE id=$2`,
      [ownerId, c.id],
    );
    expect(await visit()).toMatchObject({ apps: [{ connected: true, status: "synced" }] });
    await db.query("UPDATE connector_connections SET last_error='never send the raw error'");
    const failure = await visit();
    expect(failure).toMatchObject({ apps: [{ status: "failed" }] });
    expect(JSON.stringify(failure)).not.toContain("never send");
    await post("apps");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    await post("start");
    await start("personal");
    await post("collections");
    expect(await visit()).toMatchObject({ step: "apps", apps: [{ app: "Notion" }] });
  });
  it("allows onboarding while the gateway is starting", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    mocks.ready = false;
    expect(location(await enter())).toBe("/onboarding");
    await start("personal");
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.notion"]),
    });
    await post("collections");
    expect(location(await post("apps"))).toBe("/");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
  });

  it("lets an existing owner opt in from Add a collection without resetting progress or workspace data", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    mocks.ready = false;
    await db.query(`UPDATE users SET data='{"other":"intact"}'`);
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(location(await visit().catch((e) => e))).toBe("/");
    expect(await addCollection({ request: request() })).toMatchObject({ canStartGuide: true });
    expect(location(await post("start"))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "agent" });
    await connect("team");
    await post("start");
    expect(await visit()).toMatchObject({ step: "communication", personal: false });
    await post("communication");
    await post("collections");
    await post("apps");
    await post("finish");
    expect((await db.query("SELECT data FROM users")).rows).toEqual([
      { data: { other: "intact" } },
    ]);
    expect((await db.query("SELECT id FROM collections")).rows).toHaveLength(6);
  });

  it("accepts opt-in only from the secured original owner on this site", async () => {
    await db.query("UPDATE users SET data='{}'");
    const foreign = request({ intent: "start" });
    foreign.headers.set("origin", "https://elsewhere.example");
    expect((await action({ request: foreign }).catch((e) => e)).status).toBe(403);
    mocks.ready = false;
    expect(location(await post("start"))).toBe("/");
    expect(await addCollection({ request: request() })).toMatchObject({ canStartGuide: false });
    mocks.ready = true;
    await db.query("UPDATE workspace_users SET joined_at=joined_at + interval '1 day'");
    expect(await addCollection({ request: request() })).toMatchObject({ canStartGuide: false });
    expect((await post("start")).status).toBe(403);
    await db.query("UPDATE workspace_users SET role='reader'");
    expect((await post("start")).status).toBe(403);
    await db.query("DELETE FROM authenticator_apps");
    expect(location(await post("start"))).toMatch(/^\/secure-account/);
    expect((await db.query("SELECT data FROM users")).rows).toEqual([{ data: {} }]);
  });

  it("uses the configured model once, filters its choices and adds only confirmed private collections", async () => {
    mocks.complete.mockResolvedValue({
      content: JSON.stringify({
        ids: ["braino.ideas", "unknown", "braino.notion", "braino.notion"],
      }),
    });
    await start("personal");
    const page = await visit();
    expect(page).toMatchObject({
      step: "collections",
      selected: ["braino.documents", "braino.notion"],
    });
    expect(await visit()).toMatchObject({ step: "collections" });
    expect(mocks.complete).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.complete.mock.calls)).not.toContain("braino.product-decisions");
    expect((await db.query("select id from collections")).rows).toHaveLength(6);
    expect((await post("collections", {}, ["bogus"])).status).toBe(400);
    await post("collections", {}, ["braino.notion", "braino.notion"]);
    expect(await visit()).toMatchObject({
      step: "apps",
      apps: [{ app: "Notion", way: { kind: "keys" } }],
    });
    await post("collections", {}, ["braino.notion"]);
    const rows = await db.query(
      "select handle,visibility from collections where data->>'listing_id' is not null",
    );
    expect(rows.rows).toEqual([{ handle: "acme-notion", visibility: "private" }]);
    expect(location(await post("apps"))).toBe("/");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(location(await visit().catch((e) => e))).toBe("/");
  });
  it("keeps the agent instructions in sync when a personal workspace becomes a team", async () => {
    await start("personal");
    await post("collections");
    await post("apps");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(await personalWorkspace()).toBe(true);
    await post("start");
    await start("team");
    await post("collections");
    await post("apps");
    await post("finish");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(await personalWorkspace()).toBe(false);
  });
  it("retries only undelivered invitations and ignores blank and repeated addresses", async () => {
    mocks.email.mockResolvedValue({ send: mocks.send });
    mocks.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
    await start("team");
    await post("collections");
    await post("apps");
    const body = new URLSearchParams({ intent: "invite", role: "writer" });
    for (const email of ["a@example.com", "", "A@example.com", "b@example.com"])
      body.append("email", email);
    const response = await action({
      request: new Request(`${origin}/onboarding`, {
        method: "POST",
        headers: { cookie, origin },
        body,
      }),
    });
    expect(response).toMatchObject({ data: { failedEmails: ["b@example.com"] } });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(await visit()).toMatchObject({ step: "invite" });
  });

  const github = ["braino.codebase", "braino.github-pull-requests", "braino.github-issues"];
  async function selectedGitHub() {
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    return page.selected.filter((id) => github.includes(id));
  }

  it("preselects all three GitHub collections for a software team from one approved agent summary", async () => {
    const answer = "Desarrollamos aplicaciones móviles. Documentamos los proyectos en Notion.";
    await post("agent", { run: "local" });
    await post("audience", { audience: "team" });
    await propose(answer, "acme", ownerId, [{ name: "Notion", use: "Documentar proyectos" }]);
    await post("continue");
    expect(await visit()).toMatchObject({ step: "communication" });
    mocks.complete.mockResolvedValue({
      content: JSON.stringify({ development: "unspecified", ids: ["braino.notion"] }),
    });
    await post("communication", {}, ["Slack"]);
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.slack", ...github, "braino.notion"]),
    });
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect(mocks.complete.mock.calls[0][0].responseSchema.required).toContain("development");
    expect((await db.query("select id from collections")).rows).toHaveLength(6);
    await post("collections", {}, github);
    expect(await visit()).toMatchObject({
      step: "apps",
      apps: [
        {
          app: "GitHub",
          fills: expect.arrayContaining([
            "GitHub codebase",
            "GitHub issues",
            "GitHub pull requests",
          ]),
        },
      ],
    });
  });
  it("computes software team defaults offline", async () => {
    await start("team", [], "We review pull requests and ship software every week.");
    expect(await visit()).toMatchObject({ selected: github });
  });
  it("leaves GitHub available when the team has migrated", async () => {
    await start("team", [], "We migrated from GitHub to GitLab for code reviews.");
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    expect(page.selected).toEqual([]);
    expect(page.collections.map((c) => c.id)).toEqual(expect.arrayContaining(github));
    await post("collections", {}, [github[0]]);
    expect(await visit()).toMatchObject({ apps: [{ app: "GitHub", fills: ["GitHub codebase"] }] });
  });
  it.each([
    ["We build software on GitLab instead of GitHub.", "", "github"],
    ["Our development team uses BITBUCKET.", "", "unspecified"],
    ["We build software.", "Bitbucket", "unspecified"],
  ])(
    "respects the team's alternative host even if the model suggests GitHub (%s %s)",
    async (answer, other, development) => {
      await connect("team", answer, other ? [{ name: other, use: "Code review" }] : undefined);
      mocks.complete.mockResolvedValue({
        content: JSON.stringify({ development, ids: [...github, "braino.notion"] }),
      });
      await post("communication", {}, ["Slack"]);
      expect(await visit()).toMatchObject({ selected: ["braino.slack", "braino.notion"] });
      if (other)
        expect(
          JSON.parse(mocks.complete.mock.calls[0][0].messages[1].content).answer,
        ).not.toContain(other);
    },
  );
  it("keeps all three when a team uses GitHub alongside another host, even after a partial model pick", async () => {
    mocks.complete.mockResolvedValueOnce({
      content: JSON.stringify({ development: "github", ids: ["braino.github-issues"] }),
    });
    await start("team", [], "We keep repositories on GitLab and use GitHub for our apps.");
    expect(await visit()).toMatchObject({ selected: github });
  });
  it("recognizes both GitHub and Bitbucket offline", async () => {
    await start("team", [], "We use both GitHub and Bitbucket.");
    expect(await visit()).toMatchObject({ selected: github });
  });
  it("only recommends missing GitHub collections when setup runs again", async () => {
    await start("team", []);
    await post("collections", {}, [github[0]]);
    await post("apps");
    await post("finish");
    await post("start");
    await start("team", [], "We are a software development team.");
    expect(await selectedGitHub()).toEqual(github.slice(1));
  });
  it("does not assume GitHub for business development", async () => {
    await start("team", [], "Our business development team manages customer feedback.");
    expect(await selectedGitHub()).toEqual([]);
  });
  it("leaves personal developer defaults unchanged", async () => {
    await start("personal", [], "I build software and review code.");
    expect(await visit()).toMatchObject({ selected: ["braino.documents"] });
  });
  it("matches keywords offline, groups GitHub and offers invitations only to a team", async () => {
    await start("team");
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.slack", "braino.github-issues", "braino.notion"]),
    });
    await post("collections", {}, [
      "braino.github-issues",
      "braino.github-pull-requests",
      "braino.slack",
    ]);
    const page = await visit();
    expect(page).toMatchObject({
      step: "apps",
      apps: expect.arrayContaining([
        expect.objectContaining({
          app: "GitHub",
          way: { kind: "github" },
          fills: expect.any(Array),
        }),
      ]),
    });
    if (page.step !== "apps") throw Error("Expected connections");
    expect(page.apps).toHaveLength(2);
    expect(page.apps.find((a) => a.app === "GitHub")?.fills).toHaveLength(2);
    await post("apps");
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    expect(await visit()).toMatchObject({ step: "invite", canEmail: false, managed: true });
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "0");
    expect(await visit()).toMatchObject({ step: "invite", canEmail: false, managed: false });
    expect(location(await post("finish"))).toBe("/");
    expect(await enter()).toMatchObject({ screen: "dashboard" });
  });
  it("sends invitations through the configured provider only at the team invitation step", async () => {
    mocks.email.mockResolvedValue({ send: mocks.send });
    const fields = { role: "writer", email: "collaborator@example.com" };
    await start("team");
    await post("invite", fields);
    expect(mocks.send).not.toHaveBeenCalled();
    await post("collections");
    await post("apps");
    expect(await visit()).toMatchObject({ step: "invite", canEmail: true });
    expect(location(await post("invite", fields))).toBe("/");
    expect(mocks.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [fields.email],
        text: expect.stringContaining("/join/"),
      }),
    );
    expect(
      (await db.query("SELECT email, role FROM account_links WHERE revoked_at IS NULL")).rows,
    ).toEqual([fields]);
    expect(location(await post("finish"))).toBe("/");
  });
  it("saves team channel choices and ignores forged collections and unknown checkbox values", async () => {
    await connect("team");
    expect(location(await navigate("/collections/add/braino.slack"))).toBe("/onboarding");
    const names = ["Slack", "Microsoft Teams", "Signal", "Mattermost"];
    await post(
      "communication",
      { not_listed: "on", other_tools: "Signal, Mattermost, signal", collection: "braino.notion" },
      ["Slack", "Microsoft Teams", "Notion"],
    );
    const saved = { step: "communication", communication: names };
    const picked = await visit();
    if (picked.step !== "collections") throw Error("Expected collections");
    expect(picked.selected[0]).toBe("braino.slack");
    expect(picked.selected).not.toContain("braino.notion");
    expect((await db.query("select id from collections")).rows).toHaveLength(6);
    await post("channels");
    expect(await visit()).toMatchObject(saved);
  });
  // A workspace that still has one of the four older decision logs keeps its
  // decisions there: a fifth log would give agents two places to file one.
  it("does not offer Decisions beside an older decision log", async () => {
    await db.query(
      `UPDATE collections SET data = jsonb_set(data, '{template_handle}', '"design-decisions"')
        WHERE data->>'template_handle' = 'decisions'`,
    );
    await start("team", ["Fireflies"], "Record product and design decisions");
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    expect(page.collections.filter((c) => c.id.endsWith("decisions"))).toEqual([]);
    expect(page.selected.filter((id) => id.endsWith("decisions"))).toEqual([]);
  });
  it("suggests Fireflies for a team that picks it under its published Meetings category", async () => {
    await start("team", ["Fireflies"], "Track GitHub issues");
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    expect(page.included).toContain("Glossary");
    expect(page.included).toContain("Decisions");
    expect(page.collections.filter((c) => c.id.endsWith("decisions"))).toEqual([]);
    expect(page.collections.some((c) => c.id === "braino.glossary")).toBe(false);
    expect(page.collections.some((c) => c.id === "braino.github-issues")).toBe(true);
    expect(page.collections.find((c) => c.id === "braino.meetings")?.name).toBe("Fireflies");
    expect(page.selected[0]).toBe("braino.meetings");
    await post("collections", {}, ["braino.meetings"]);
    expect(await visit()).toMatchObject({
      step: "apps",
      apps: [{ app: "Fireflies", way: { kind: "keys", pluginId: "braino.fireflies" } }],
    });
  });
  it("accepts a custom tool alone and leaves unmatched names out of the catalog and model request", async () => {
    await connect("team");
    for (const invalid of ["   ", "x".repeat(201)]) {
      expect(
        (await post("communication", { not_listed: "on", other_tools: invalid })).init.status,
      ).toBe(400);
      expect(await visit()).toMatchObject({ step: "communication" });
    }
    await post("communication", { not_listed: "on", other_tools: "  Team radio  " });
    expect(JSON.stringify(mocks.complete.mock.calls)).not.toContain("Team radio");
    const picked = await visit();
    if (picked.step !== "collections") throw Error("Expected collections");
    expect(picked.selected).not.toContain("braino.slack");
    await post("collections");
    expect(await visit()).toMatchObject({ step: "apps", apps: [] });
  });
  it("assumes no chat app for a team that picked none", async () => {
    await start("team", []);
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    expect(page.selected).not.toContain("braino.slack");
  });
  it("preserves a team’s saved answers when resuming a review after an upgrade", async () => {
    await db.query(
      `UPDATE users SET data='{"collectionSetup":{"step":"uses","personal":false,"communication":["Slack"],"answer":"Team meetings"}}'`,
    );
    expect(await visit()).toMatchObject({ step: "communication", communication: ["Slack"] });
    await post("communication", {}, ["Slack"]);
    expect(await visit()).toMatchObject({ selected: expect.arrayContaining(["braino.slack"]) });
  });
  it("resumes a retired personal form with no tools directly at collections", async () => {
    await db.query(`UPDATE users SET data='{"collectionSetup":{"step":"uses","personal":true}}'`);
    expect(location(await visit().catch((e) => e))).toBe("/onboarding");
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: [],
    });
    expect(mocks.complete).not.toHaveBeenCalled();
    await post("collections");
    expect(await visit()).toMatchObject({ step: "apps" });
  });
  it("skips unused steps and clears the private answer when finished", async () => {
    await start("personal");
    expect(location(await post("collections", {}, ["braino.documents"]))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "apps", apps: [] });
    await post("apps");
    expect((await db.query("select data from users")).rows).toEqual([
      { data: { personalUse: true } },
    ]);
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(await personalWorkspace()).toBe(true);
  });
  it("guards direct requests before security and model readiness, checks origin and role", async () => {
    const foreign = request({ intent: "skip" });
    foreign.headers.set("origin", "https://elsewhere.example");
    expect((await action({ request: foreign }).catch((e) => e)).status).toBe(403);
    mocks.ready = false;
    expect(location(await visit().catch((e) => e))).toBe("/");
    expect(location(await post("skip"))).toBe("/");
    mocks.ready = true;
    await db.query("UPDATE workspace_users SET role='reader'");
    expect((await post("skip")).status).toBe(403);
    await db.query("UPDATE workspace_users SET role='owner'");
    await db.query("delete from authenticator_apps");
    expect(location(await post("skip"))).toMatch(/^\/secure-account/);
    expect(mocks.complete).not.toHaveBeenCalled();
  });
  it("resumes communication without requiring a manual list and keeps agent recommendations on Skip", async () => {
    await connect("team");

    expect(location(await post("skip"))).toBe("/onboarding");
    expect(location(await enter())).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "communication", personal: false });
    await post("skip", { from: "communication" });
    expect(await visit()).toMatchObject({ step: "collections" });
    expect(mocks.complete).toHaveBeenCalledOnce();
    expect((await db.query("select id from collections")).rows).toHaveLength(6);
  });
});
it("only discovers connections on owner setup screens and keeps manual entry on gateway failures", async () => {
  vi.stubEnv("BRAINO_PLUGIN_GATEWAY_URL", "https://plugins.braino.dev");
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ providers: ["slack", "notion", "google_drive"] }))
    .mockRejectedValueOnce(Error("down"));
  vi.stubGlobal("fetch", fetcher);
  expect(await navigate("/")).toMatchObject({ oauth: [] });
  expect(fetcher).not.toHaveBeenCalled();
  expect(await navigate("/onboarding")).toMatchObject({
    oauth: ["slack", "notion", "google_drive"],
  });
  vi.stubEnv("BRAINO_PLUGIN_GATEWAY_URL", "https://offline.example");
  expect(await navigate("/onboarding")).toMatchObject({ oauth: [] });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("finds the same decision under each category, without showing unrelated decisions", async () => {
  const params = { collectionHandle: "acme-decisions" };
  for (const [prose, categories] of [
    ["Require a second factor", "Product, Security"],
    ["Switch storage", "Architecture"],
  ] as const) {
    const result = await saveRecord({
      params,
      request: request({ intent: "create", node_type: "decision", prose, categories }),
    });
    expect(result.status).toBe(302);
  }
  const read = (category: string) =>
    records({ params, request: page(`/acme-decisions?category=${category}`) });
  const product = await read("Product");
  expect(product.categories).toEqual(["Architecture", "Product", "Security"]);
  expect(product.nodes).toMatchObject([
    { title: "Require a second factor", categories: ["Product", "Security"] },
  ]);
  expect((await read("Security")).nodes).toEqual(product.nodes);
  expect((await read("")).nodes).toHaveLength(2);
});
