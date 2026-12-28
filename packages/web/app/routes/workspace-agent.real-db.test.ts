// Connect your agents (/workspaces/<handle>/agent), against a real Postgres.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace, recordHookBriefing } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import ConnectAgents, { action, loader } from "./workspace-agent";

const HOST = "https://knowledge.example";
let db: PGlite;
let restore: () => void;
let cookie: string;
let ownerId: string;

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
  ownerId = setup.owner.id;
  cookie = createSessionCookie({ userId: setup.owner.id, stamp: setup.owner.stamp }).split(";")[0];
});
afterEach(() => restore());

function request(path: string, init: RequestInit = {}) {
  return new Request(`${HOST}${path}`, {
    ...init,
    headers: { cookie, ...(init.headers ?? {}) },
  });
}

async function thrown(promise: Promise<unknown>): Promise<Response> {
  try {
    await promise;
  } catch (caught) {
    if (caught instanceof Response) return caught;
    throw caught;
  }
  throw new Error("Expected a redirect.");
}

function renderAgent(page: Awaited<ReturnType<typeof loader>>) {
  const router = createMemoryRouter([{ path: "/", id: "agent", Component: ConnectAgents }], {
    hydrationData: { loaderData: { agent: page } },
  });
  try {
    return renderToStaticMarkup(createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
}

describe("Connect your agents", () => {
  it("sends a signed-out visitor to sign in and back", async () => {
    const response = await thrown(
      loader({
        request: new Request(`${HOST}/workspaces/acme/agent?run=cloud`),
        params: { workspaceHandle: "acme" },
      }),
    );
    expect(response.headers.get("location")).toBe(
      `/?next=${encodeURIComponent("/workspaces/acme/agent?run=cloud")}`,
    );
  });

  it("leads another handle to this instance's one workspace", async () => {
    const response = await thrown(
      loader({
        request: request("/workspaces/old-name/agent?run=personal"),
        params: { workspaceHandle: "old-name" },
      }),
    );
    expect(response.headers.get("location")).toBe("/workspaces/acme/agent?run=personal");
  });

  it("keeps the personal setup prompt out of the owner’s connection screen", async () => {
    await db.query("INSERT INTO authenticator_apps(user_id,secret) VALUES ($1,'test')", [ownerId]);
    const assistant = () =>
      loader({
        request: request("/workspaces/acme/agent?run=personal"),
        params: { workspaceHandle: "acme" },
      });
    expect((await assistant()).setup).not.toContain("braino_propose_setup");
    await db.query(
      `UPDATE users SET data='{"collectionSetup":{"step":"connect","run":"personal","personal":true}}'`,
    );
    const page = await assistant();
    expect(page.settingUp).toBe(true);
    expect(page.setup).toBe("");
    expect(page.connection).toBe("waiting");
  });

  it("offers Cloud after onboarding, but shows the two setup choices for an old Cloud link", async () => {
    await db.query("INSERT INTO authenticator_apps(user_id,secret) VALUES ($1,'test')", [ownerId]);
    const open = (query = "") =>
      loader({
        request: request(`/workspaces/acme/agent${query}`),
        params: { workspaceHandle: "acme" },
      });
    await db.query(
      `UPDATE users SET data='{"collectionSetup":{"step":"connect","run":"cloud","personal":false}}'`,
    );
    for (const query of ["", "?run=cloud"]) {
      const html = renderAgent(await open(query));
      expect(html).toContain("?run=local");
      expect(html).toContain("?run=personal");
      expect(html).not.toContain("?run=cloud");
      expect(html).not.toContain("Give each agent a key");
      expect(html).toContain("Skip");
    }
    await db.query("UPDATE users SET data=data-'collectionSetup'");
    expect(renderAgent(await open())).toContain("?run=cloud");
    expect(renderAgent(await open("?run=local"))).toContain("Set up cloud agents");
    expect(renderAgent(await open("?run=cloud"))).toContain("Give each agent a key");
  });

  it.each(["local", "personal"])(
    "shows two instructions and waits for an approved write from a %s agent",
    async (run) => {
      await db.query("INSERT INTO authenticator_apps(user_id,secret) VALUES ($1,'test')", [
        ownerId,
      ]);
      await db.query("UPDATE users SET data=$1", [
        JSON.stringify({ collectionSetup: { step: "connect", personal: false, run } }),
      ]);
      const page = await loader({
        request: request(`/workspaces/acme/agent?run=${run}`),
        params: { workspaceHandle: "acme" },
      });
      expect(page.setup).toBe("");
      expect(page.agentSetup).toBeNull();
      expect(page.summary).toBeNull();
      expect(page.connection).toBe("waiting");
      for (const state of ["waiting", "computer", "connected", "ready"] as const) {
        const html = renderAgent({ ...page, connection: state });
        const text = html.replace(/<[^>]*>/g, "");
        expect(html).not.toContain("?run=cloud");
        expect(text).not.toContain("Set up cloud agents");
        expect(text).toContain("1. Connect agent");
        expect(text).toContain("2. Test connection");
        expect(text).not.toMatch(/Step 1 of|Computer linked|Continue to tools/);
        if (run === "local") expect(html).toContain("npx braino connect acme");
        expect(text).toContain("In your first message to the user, list the tools");
        expect(text).toContain("preferences and recent tasks…");
        expect(text).not.toContain("braino_propose_setup");
        expect(text.match(/Copy full prompt/g)).toHaveLength(1);
        expect(text).toContain("Agents chats");
        expect(html).toMatch(/<button[^>]*value="skip"(?![^>]*disabled)[^>]*>Skip/);
        expect(html).toMatch(/<button[^>]*value="continue"[^>]*>Continue</);
        expect(/<button[^>]*value="continue"[^>]* disabled=/.test(html)).toBe(state !== "ready");
      }
    },
  );

  it.each(["reader", "writer"])(
    "keeps an invited %s's workflow in their own chat",
    async (role) => {
      await db.query("INSERT INTO authenticator_apps(user_id,secret) VALUES ($1,'test')", [
        ownerId,
      ]);
      await db.query("UPDATE workspace_users SET role=$1", [role]);
      await db.exec(`INSERT INTO workspace_onboarding(workspace_id,user_id,joined_as)
      SELECT workspace_id,user_id,'invitee' FROM workspace_users`);
      const connect = (run: string) =>
        loader({
          request: request(`/workspaces/acme/agent?run=${run}`),
          params: { workspaceHandle: "acme" },
        });
      expect((await connect("cloud")).run).toBeNull();
      for (const run of ["local", "personal"]) {
        const page = await connect(run);
        expect(page.settingUp).toBe(false);
        const prompt = run === "personal" ? page.setup : page.summary;
        expect(prompt).toContain("what they do with each");
        expect(prompt).toContain("Keep the summary in this chat");
        if (role === "reader") expect(prompt).not.toContain("write a Log");
        expect(prompt).not.toContain("braino_propose_setup");
      }
      await db.query("DELETE FROM workspace_onboarding");
      expect((await connect("local")).summary).toBeNull();
    },
  );

  it("shows the agents the hook briefs, and makes a cloud agent's key", async () => {
    await recordHookBriefing(db as unknown as PoolClient, { userId: ownerId, agent: "codex" });
    const page = await loader({
      request: request("/workspaces/acme/agent?run=cloud"),
      params: { workspaceHandle: "acme" },
    });
    expect(page.run).toBe("cloud");
    expect(page.hooks).toEqual([{ agent: "Codex", briefedAt: expect.any(String) }]);
    expect(page.agents).toEqual([]);
    expect(page.computers).toEqual([]);

    const made = await action({
      request: request("/workspaces/acme/agent?run=cloud", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ intent: "cloud-key", agent: "Codex" }),
      }),
      params: { workspaceHandle: "acme" },
    });
    expect(made).toEqual({ agent: "Codex", key: expect.stringMatching(/^braino_at_/) });
    const tokens = await db.query<{ token_name: string }>(
      "SELECT token_name FROM oauth_access_tokens WHERE NOT revoked",
    );
    expect(tokens.rows).toEqual([{ token_name: "Codex · acme" }]);
  });

  it("lists the computers `braino connect` set up, but not other keys", async () => {
    const { COMPUTER_LABEL_PREFIX, createMcpToken } = await import("@braino/host");
    const workspace = await db.query<{ id: string }>("SELECT id FROM workspaces");
    for (const label of [`${COMPUTER_LABEL_PREFIX}studio-mac`, "Copilot · acme"]) {
      await createMcpToken(db as unknown as PoolClient, {
        workspaceId: workspace.rows[0].id,
        userId: ownerId,
        label,
      });
    }
    await db.query("UPDATE oauth_access_tokens SET last_used_at = now() WHERE token_name = $1", [
      `${COMPUTER_LABEL_PREFIX}studio-mac`,
    ]);
    const page = await loader({
      request: request("/workspaces/acme/agent?run=local"),
      params: { workspaceHandle: "acme" },
    });
    expect(page.computers).toEqual([
      { id: expect.any(String), name: "studio-mac", lastUsedAt: expect.any(String) },
    ]);
  });
});
