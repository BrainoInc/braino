// Connect your agents (/workspaces/<handle>/agent), against a real Postgres.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace, recordHookBriefing } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import { action, loader } from "./workspace-agent";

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

  it("gives a personal assistant one setup message with a one-time request for the owner's draft", async () => {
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
    expect(page.setup).toContain("standing rules");
    expect(page.setup).toContain("wait for my explicit approval");
    expect(page.setup).toContain('braino_propose_setup with workspace "acme"');
  });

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
