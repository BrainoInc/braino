// A collection's settings against a real Postgres (PGlite): only an owner of
// the workspace or of the collection may change them, and a deleted collection
// is kept for the retention period, then purged with everything in it.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import {
  DELETED_COLLECTION_RETENTION_DAYS,
  applyChangeset,
  initializeSingleWorkspace,
  purgeExpiredDeletedCollections,
} from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import { loader as collectionPage } from "./$collectionHandle";
import { action, loader } from "./$collectionHandle.settings";

const HOST = "https://knowledge.example";
const HANDLE = "acme-ideas";

let db: PGlite;
let restore: () => void;
let workspaceId: string;
let ownerCookie: string;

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
  workspaceId = setup.workspace.id;
  ownerCookie = cookieFor(setup.owner.id, setup.owner.stamp);
});
afterEach(() => restore());

function cookieFor(userId: string, stamp: string): string {
  return createSessionCookie({ userId, stamp }).split(";")[0] ?? "";
}

/** A person in the workspace with `role`, and, optionally, a role on the collection. */
async function person(id: string, role: string, collectionRole?: string): Promise<string> {
  const user = await db.query<{ stamp: string }>(
    `INSERT INTO users (id, username, name, email, password_hash, data)
     VALUES ($1, $1, $1, $1 || '@acme.example', 'x', '{}'::jsonb) RETURNING stamp`,
    [id],
  );
  await db.query("INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ($1, $2, $3)", [
    workspaceId,
    id,
    role,
  ]);
  if (collectionRole) {
    await db.query(
      `INSERT INTO collection_users (collection_id, user_id, role, joined_at)
       SELECT id, $2, $3, now() FROM collections WHERE handle = $1`,
      [HANDLE, id, collectionRole],
    );
  }
  return cookieFor(id, user.rows[0]?.stamp ?? "");
}

function post(cookie: string, fields: Record<string, string>, origin = HOST): Request {
  return new Request(`${HOST}/${HANDLE}/settings`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

async function settle<T>(promise: Promise<T>): Promise<T | Response> {
  try {
    return await promise;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

async function collection(handle = HANDLE) {
  const row = await db.query<{ goal: string; visibility: string; deleted_at: string | null }>(
    "SELECT goal, visibility, deleted_at FROM collections WHERE handle = $1",
    [handle],
  );
  return row.rows[0];
}

const params = { collectionHandle: HANDLE };

describe("collection settings", () => {
  it("lets the workspace's owner change the goal, visibility and handle", async () => {
    const page = await loader({
      request: new Request(`${HOST}/${HANDLE}/settings`, { headers: { cookie: ownerCookie } }),
      params,
    });
    expect(page).toMatchObject({ handle: HANDLE, visibility: "private", template: "ideas" });

    const goal = await action({
      request: post(ownerCookie, { intent: "update-goal", goal: "What we might build." }),
      params,
    });
    expect((goal as Response).headers.get("Location")).toBe(`/${HANDLE}/settings`);
    const visible = await action({
      request: post(ownerCookie, { intent: "update-visibility", visibility: "public" }),
      params,
    });
    expect((visible as Response).status).toBe(302);
    expect(await collection()).toMatchObject({
      goal: "What we might build.",
      visibility: "public",
    });

    const renamed = await action({
      request: post(ownerCookie, { intent: "rename-handle", collection_handle: "acme-thoughts" }),
      params,
    });
    expect((renamed as Response).headers.get("Location")).toBe("/acme-thoughts");
    expect(await collection()).toBeUndefined();
    expect(await collection("acme-thoughts")).toMatchObject({ goal: "What we might build." });
  });

  it("refuses a taken or malformed handle", async () => {
    expect(
      await action({
        request: post(ownerCookie, { intent: "rename-handle", collection_handle: "acme-glossary" }),
        params,
      }),
    ).toEqual({ error: 'Collection handle "acme-glossary" is already taken.' });
    expect(
      await action({
        request: post(ownerCookie, { intent: "rename-handle", collection_handle: "-Bad Handle" }),
        params,
      }),
    ).toEqual({
      error:
        "Collection handle can use lowercase letters, numbers, hyphens, or underscores, and must start with a letter or number.",
    });
    expect(await collection()).toBeDefined();
  });

  it("lets an owner of the collection who is not a workspace owner change it", async () => {
    const cookie = await person("user_curator", "writer", "owner");
    const result = await action({
      request: post(cookie, { intent: "update-goal", goal: "Curated." }),
      params,
    });
    expect((result as Response).status).toBe(302);
    expect(await collection()).toMatchObject({ goal: "Curated." });
  });

  it("refuses a member who doesn't own it, and hides it from anyone outside", async () => {
    const writer = await person("user_writer", "writer", "writer");
    const page = await settle(
      loader({
        request: new Request(`${HOST}/${HANDLE}/settings`, { headers: { cookie: writer } }),
        params,
      }),
    );
    expect((page as Response).status).toBe(403);
    const change = await settle(
      action({
        request: post(writer, { intent: "update-visibility", visibility: "public" }),
        params,
      }),
    );
    expect((change as Response).status).toBe(403);
    const remove = await settle(
      action({ request: post(writer, { intent: "delete", confirm_handle: HANDLE }), params }),
    );
    expect((remove as Response).status).toBe(403);
    expect(await collection()).toMatchObject({ visibility: "private", deleted_at: null });

    // Its collection page offers the owner Settings, and not the writer.
    const ownerView = await collectionPage({
      request: new Request(`${HOST}/${HANDLE}`, { headers: { cookie: ownerCookie } }),
      params,
    });
    expect(ownerView.canManage).toBe(true);
    const writerView = await collectionPage({
      request: new Request(`${HOST}/${HANDLE}`, { headers: { cookie: writer } }),
      params,
    });
    expect(writerView.canManage).toBe(false);

    const outsider = await db.query<{ stamp: string }>(
      `INSERT INTO users (id, username, name, email, password_hash, data)
       VALUES ('user_out', 'out', 'Out', 'out@else.example', 'x', '{}'::jsonb) RETURNING stamp`,
    );
    const hidden = await settle(
      loader({
        request: new Request(`${HOST}/${HANDLE}/settings`, {
          headers: { cookie: cookieFor("user_out", outsider.rows[0]?.stamp ?? "") },
        }),
        params,
      }),
    );
    expect((hidden as Response).status).toBe(404);
  });

  it("refuses a change posted from another site", async () => {
    const result = await settle(
      action({
        request: post(ownerCookie, { intent: "update-goal", goal: "x" }, "https://evil.example"),
        params,
      }),
    );
    expect((result as Response).status).toBe(403);
  });

  it("deletes only once the handle is typed, then purges it after the retention period", async () => {
    const captured = await applyChangeset(db as unknown as PoolClient, {
      collectionHandle: HANDLE,
      actorId: (await db.query<{ id: string }>("SELECT id FROM users LIMIT 1")).rows[0]?.id ?? "",
      source: "ui",
      reason: "test",
      operations: [{ op: "create", node_type: "idea", body: { prose: "Ship settings." } }],
    });
    const nodeId = captured.results[0]?.id;
    expect(nodeId).toBeTruthy();

    expect(
      await action({
        request: post(ownerCookie, { intent: "delete", confirm_handle: "nope" }),
        params,
      }),
    ).toEqual({ error: `To confirm, type the collection handle exactly: "${HANDLE}".` });
    expect(await collection()).toMatchObject({ deleted_at: null });

    const deleted = await action({
      request: post(ownerCookie, { intent: "delete", confirm_handle: HANDLE }),
      params,
    });
    expect((deleted as Response).headers.get("Location")).toBe("/");
    // Gone from every page, its handle free again, its rows kept.
    expect(await collection()).toBeUndefined();
    const page = await settle(
      loader({
        request: new Request(`${HOST}/${HANDLE}/settings`, { headers: { cookie: ownerCookie } }),
        params,
      }),
    );
    expect((page as Response).status).toBe(404);
    const tombstone = await db.query<{ id: string; deleted_at: Date }>(
      "SELECT id, deleted_at FROM collections WHERE deleted_at IS NOT NULL",
    );
    expect(tombstone.rows).toHaveLength(1);
    const deletedAt = new Date(tombstone.rows[0]?.deleted_at ?? 0);

    const day = 24 * 60 * 60 * 1000;
    const kept = await purgeExpiredDeletedCollections(
      new Date(deletedAt.getTime() + (DELETED_COLLECTION_RETENTION_DAYS - 1) * day),
    );
    expect(kept.purged).toEqual([]);
    expect((await db.query("SELECT 1 FROM nodes WHERE id = $1", [nodeId])).rows).toHaveLength(1);

    const purged = await purgeExpiredDeletedCollections(
      new Date(deletedAt.getTime() + (DELETED_COLLECTION_RETENTION_DAYS + 1) * day),
    );
    expect(purged.purged.map((row) => row.id)).toEqual([tombstone.rows[0]?.id]);
    expect(
      (await db.query("SELECT 1 FROM collections WHERE id = $1", [tombstone.rows[0]?.id])).rows,
    ).toHaveLength(0);
    expect((await db.query("SELECT 1 FROM nodes WHERE id = $1", [nodeId])).rows).toHaveLength(0);
  });
});
