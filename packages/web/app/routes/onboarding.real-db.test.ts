// Exercise first run against Postgres, with only the remote catalog, mail and models offline.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { handleMcpMessage } from "../lib/mcp-server";
import { createSessionCookie } from "../lib/session.server";
import { loader as home } from "./_index";
import { loader as addCollection } from "./collections.add";
import { action, loader } from "./onboarding";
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
    collectionCatalog: async () => ({
      releases: [...actual.BUILT_IN_COLLECTIONS],
      marketplaceUnavailable: true,
    }),
  };
});
const origin = "https://test.example";
let db: PGlite;
let restore: () => void;
let cookie: string;
let ownerId: string;
const request = (fields?: Record<string, string>, collections: string[] = []) => {
  const body = new URLSearchParams(fields);
  for (const id of collections) body.append("collection", id);
  return new Request(`${origin}/onboarding`, {
    headers: { cookie, origin },
    ...(fields ? { method: "POST", body } : {}),
  });
};
const enter = () =>
  home({ request: new Request(`${origin}/`, { headers: { cookie } }) }).catch((e) => e);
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
});

const visit = async () => loader({ request: request() });
const post = async (
  intent: string,
  fields: Record<string, string> = {},
  collections: string[] = [],
) => action({ request: request({ intent, ...fields }, collections) }).catch((e) => e);
async function start(audience: string, communication = ["braino.slack"]) {
  expect(await visit()).toMatchObject({ step: "audience" });
  await post("audience", { audience });
  if (audience === "team") {
    expect(await visit()).toMatchObject({ step: "communication" });
    await post("communication", {}, communication);
  }
  expect(await visit()).toMatchObject({ step: "uses" });
  await post("uses", { answer: "Track GitHub issues and use Notion" });
}
describe("collection onboarding", () => {
  it.each(["1", "0"])(
    "guides only a new owner after models are ready (managed=%s)",
    async (managed) => {
      vi.stubEnv("BRAINO_MANAGED_PROVIDERS", managed);
      expect(location(await enter())).toBe("/onboarding");
      await db.query("UPDATE users SET data='{}'");
      expect(await enter()).toMatchObject({ screen: "dashboard" });
    },
  );

  it("shows two independent agent steps after skipping and requires this member's agent note", async () => {
    expect(location(await post("skip"))).toBe("/");
    const connect = { screen: "agent", view: { pending: "mcp", workspaceHandle: "acme" } };
    expect(await enter()).toMatchObject(connect);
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
    await post("skip");
    expect(await enter()).toMatchObject({ screen: "agent" });
    await post("start");
    await start("personal");
    await post("collections");
    expect(await visit()).toMatchObject({ step: "apps", apps: [{ app: "Notion" }] });
  });
  it("opens managed onboarding and the agent steps while the gateway is starting", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    mocks.ready = false;
    expect(location(await enter())).toBe("/onboarding");
    await start("personal");
    expect(await visit()).toMatchObject({
      step: "collections",
      selected: expect.arrayContaining(["braino.notion"]),
    });
    expect(location(await post("skip"))).toBe("/");
    expect(await enter()).toMatchObject({ screen: "agent" });
  });

  it("lets an existing owner opt in from Add a collection without resetting progress or workspace data", async () => {
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    mocks.ready = false;
    await db.query(`UPDATE users SET data='{"other":"intact"}'`);
    expect(await enter()).toMatchObject({ screen: "dashboard" });
    expect(location(await visit().catch((e) => e))).toBe("/");
    expect(await addCollection({ request: request() })).toMatchObject({ canStartGuide: true });
    expect(location(await post("start"))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "audience" });
    await post("audience", { audience: "team" });
    await post("start");
    expect(await visit()).toMatchObject({ step: "communication", personal: false });
    await post("skip");
    expect((await db.query("SELECT data FROM users")).rows).toEqual([
      { data: { other: "intact" } },
    ]);
    expect((await db.query("SELECT id FROM collections")).rows).toHaveLength(9);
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
    expect((await db.query("select id from collections")).rows).toHaveLength(9);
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
    expect(await enter()).toMatchObject({ screen: "agent" });
    expect(location(await visit().catch((e) => e))).toBe("/");
  });
  it("keeps the agent instructions in sync when a personal workspace becomes a team", async () => {
    await start("personal");
    await post("skip");
    expect(await enter()).toMatchObject({ screen: "agent", view: { personal: true } });
    await post("start");
    await start("team");
    await post("skip");
    expect(await enter()).toMatchObject({ screen: "agent", view: { personal: false } });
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
    expect(await enter()).toMatchObject({ screen: "agent" });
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
  it("asks a team how it communicates and suggests only what it picked", async () => {
    await post("audience", { audience: "team" });
    const page = await visit();
    if (page.step !== "communication") throw Error("Expected how the team communicates");
    expect(page.collections.map((c) => c.id)).toEqual(["braino.slack"]);
    // Only a chat or meeting collection counts as an answer.
    await post("communication", {}, ["braino.slack", "braino.notion", "bogus"]);
    expect(await visit()).toMatchObject({ step: "uses", communication: ["braino.slack"] });
    await post("uses", { answer: "Track GitHub issues" });
    const picked = await visit();
    if (picked.step !== "collections") throw Error("Expected collections");
    expect(picked.selected[0]).toBe("braino.slack");
    // Changing the answer keeps how the team communicates.
    await post("change");
    expect(await visit()).toMatchObject({ step: "uses", communication: ["braino.slack"] });
  });
  it("assumes no chat app for a team that picked none", async () => {
    await start("team", []);
    const page = await visit();
    if (page.step !== "collections") throw Error("Expected collections");
    expect(page.selected).not.toContain("braino.slack");
  });
  it("doesn't ask a team how it communicates once there is nothing left to pick", async () => {
    await start("team");
    await post("collections", {}, ["braino.slack"]);
    await post("skip");
    await post("start");
    await post("audience", { audience: "team" });
    expect(await visit()).toMatchObject({ step: "uses", personal: false });
  });
  it("skips unused steps and clears the private answer when finished", async () => {
    await start("personal");
    expect(location(await post("collections", {}, ["braino.documents"]))).toBe("/onboarding");
    expect(await visit()).toMatchObject({ step: "apps", apps: [] });
    await post("apps");
    expect((await db.query("select data from users")).rows).toEqual([
      { data: { personalUse: true } },
    ]);
    expect(await enter()).toMatchObject({ screen: "agent", view: { personal: true } });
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
  it("lets the owner skip without creating anything or returning next sign-in", async () => {
    await post("audience", { audience: "team" });
    await post("communication");
    expect((await post("uses", { answer: "   " })).init.status).toBe(400);
    expect(location(await post("skip"))).toBe("/");
    expect(await enter()).toMatchObject({ screen: "agent" });
    expect((await db.query("select id from collections")).rows).toHaveLength(9);
  });
});
