// /digest/daily|weekly|unsubscribe?t=…: a Times email's links, against a real Postgres.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace, timesSubscriptionToken } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { action, loader } from "./digest.$setting";

const KEY = "k".repeat(40);
let db: PGlite;
let restore: () => void;
let token: string;
let member: { workspaceId: string; userId: string };

beforeEach(async () => {
  process.env.DOCO_ENCRYPTION_KEY = KEY;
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
  member = { workspaceId: setup.workspace.id, userId: setup.owner.id };
  token = timesSubscriptionToken(member, KEY);
});
afterEach(() => restore());

const digest = async () =>
  (
    await db.query<{ digest: string }>(
      "SELECT digest FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
      [member.workspaceId, member.userId],
    )
  ).rows[0]?.digest;

describe("a Times email's links", () => {
  it("switches to weekly in one click, without signing in", async () => {
    const view = await loader({
      request: new Request(`https://braino.example/digest/weekly?t=${encodeURIComponent(token)}`),
      params: { setting: "weekly" },
    });
    expect(view).toEqual({
      state: "weekly",
      workspaceHandle: "acme",
      title: "The Acme Times",
      token,
    });
    expect(await digest()).toBe("weekly");
  });

  it("unsubscribes on a mail client's one-click POST", async () => {
    const view = await action({
      request: new Request(
        `https://braino.example/digest/unsubscribe?t=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "List-Unsubscribe=One-Click",
        },
      ),
      params: { setting: "unsubscribe" },
    });
    expect(view).toMatchObject({ state: "off" });
    expect(await digest()).toBe("off");
  });

  it("changes nothing for a tampered link or an unknown setting", async () => {
    await expect(
      loader({
        request: new Request("https://braino.example/digest/unsubscribe?t=tampered"),
        params: { setting: "unsubscribe" },
      }),
    ).resolves.toEqual({ state: "invalid" });
    await expect(
      loader({
        request: new Request(`https://braino.example/digest/hourly?t=${token}`),
        params: { setting: "hourly" },
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await digest()).toBe("daily");
  });
});
