// Data portability and the JSON API's bearer auth against a real Postgres
// (PGlite): the workspace export, a collection's snapshot, whoami, the agent
// bootstrap, the by-id lookups and status.json. Ported from hosted Braino's
// routes/__tests__/workspace-data.real-db.test.ts,
// collection-snapshot-export.test.ts and agent-bootstrap.test.ts, which mock
// the session and access checks; here every request goes through the real
// cookie or MCP token.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { createMcpToken, initializeSingleWorkspace, revokeMcpToken } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import { loader as authoringContract } from "./$collectionHandle.api.authoring-contract[.]json";
import { action as changesets } from "./$collectionHandle.api.changesets[.]json";
import { loader as status } from "./$collectionHandle.status[.]json";
import { loader as bootstrap } from "./api.v1.agent-bootstrap[.]json";
import { loader as snapshot } from "./api.v1.collections.$collectionHandle.snapshot[.]json";
import { loader as collectionById } from "./api.v1.collections.$collectionId[.]json";
import { loader as collections } from "./api.v1.collections[.]json";
import { loader as search } from "./api.v1.search[.]json";
import { loader as whoami } from "./api.v1.whoami[.]json";
import { loader as byId } from "./by-id.$collectionId";
import { loader as exportWorkspace } from "./workspaces.$workspaceHandle.export[.]json";

const HOST = "https://knowledge.example";

let db: PGlite;
let restore: () => void;
let workspaceId: string;
let ownerId: string;
const cookies: Record<string, string> = {};
const tokens: Record<string, string> = {};

async function addUser(id: string, username: string, name: string): Promise<string> {
  const made = await db.query<{ stamp: string }>(
    `INSERT INTO users (id, username, name, email, data) VALUES ($1, $2, $3, $4, '{}')
     RETURNING stamp`,
    [id, username, name, `${username}@example.com`],
  );
  return createSessionCookie({ userId: id, stamp: made.rows[0]?.stamp ?? "" }).split(";")[0] ?? "";
}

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
  ownerId = setup.owner.id;
  cookies.owner = createSessionCookie({ userId: ownerId, stamp: setup.owner.stamp }).split(
    ";",
  )[0] as string;
  cookies.writer = await addUser("user_writer", "writer", "Wendy Writer");
  cookies.reader = await addUser("user_reader", "reader", "Rita Reader");
  cookies.guest = await addUser("user_guest", "guest", "Gus Guest");
  cookies.outsider = await addUser("user_outsider", "outsider", "Olga Outsider");
  // Only the collections below, not the ones setup starts the workspace with.
  await db.query("DELETE FROM collections WHERE workspace_id = $1", [workspaceId]);
  await db.query(
    `UPDATE workspaces SET constitution = 'Ship together', pr_brief_line = true WHERE id = $1`,
    [workspaceId],
  );
  await db.query(
    `INSERT INTO workspace_users (workspace_id, user_id, role, write_types) VALUES
       ($1, 'user_writer', 'writer', ARRAY['*']), ($1, 'user_reader', 'reader', ARRAY[]::text[])`,
    [workspaceId],
  );
  await db.query(
    `INSERT INTO collections (id, handle, workspace_id, owner_id, goal, data, deleted_at) VALUES
       ('collection_01NOTES000000000000000000', 'notes', $1, $1, 'Decide in the open',
        '{"secret":"collection-credential"}', NULL),
       ('collection_01PRIVATE0000000000000000', 'private-notes', $1, 'user_writer', '', '{}', NULL),
       ('collection_01DELETED0000000000000000', 'deleted-notes', $1, $1, '', '{}', now()),
       ('collection_01SHARED00000000000000000', 'shared', $1, $1, '', '{}', NULL)`,
    [workspaceId],
  );
  await db.query(
    `INSERT INTO collection_users (collection_id, user_id, role) VALUES
       ('collection_01SHARED00000000000000000', 'user_guest', 'reader')`,
  );
  await db.query(
    `INSERT INTO nodes (id, collection_id, node_type, prose) VALUES
       ('decision_01A', 'collection_01NOTES000000000000000000', 'decision', 'Current decision'),
       ('decision_01B', 'collection_01SHARED00000000000000000', 'decision', 'Shared decision'),
       ('log_01C', 'collection_01NOTES000000000000000000', 'log', 'A log')`,
  );
  await db.query(
    `INSERT INTO policies (id, collection_id, kind, data) VALUES
       ('policy_01N', 'collection_01NOTES000000000000000000', 'suggestion',
        '{"predicate":{"agent_instruction":"Cite the decision"}}'),
       ('policy_01S', 'collection_01SHARED00000000000000000', 'suggestion',
        '{"predicate":{"agent_instruction":"Shared rule"}}')`,
  );
  await db.query(
    `INSERT INTO chat_conversations (id, user_id, workspace_id) VALUES ('chat_a', $1, $2)`,
    [ownerId, workspaceId],
  );
  await db.query(`INSERT INTO changesets (tx_id, collection_id) VALUES
    (42, 'collection_01NOTES000000000000000000')`);
  await db.query(
    `INSERT INTO node_versions (entity_id, entity_type, version, op, payload, tx_id)
     VALUES ('decision_01A', 'decision', 1, 'create', '{"prose":"Earlier decision"}', 42)`,
  );
  await db.query(
    `INSERT INTO hook_tokens (token, workspace_id, created_by_user_id)
     VALUES ('hook-credential', $1, $2)`,
    [workspaceId, ownerId],
  );
  await db.query(
    `INSERT INTO github_connections (id, workspace_id, repository, token_sealed, issues_collection_id,
       pull_requests_collection_id, code_collection_id, created_by_user_id)
     VALUES ('gh', $1, 'acme/repo', 'github-credential', 'collection_01NOTES000000000000000000',
       'collection_01NOTES000000000000000000', 'collection_01NOTES000000000000000000', $2)`,
    [workspaceId, ownerId],
  );
  for (const [who, userId] of [
    ["owner", ownerId],
    ["writer", "user_writer"],
    ["reader", "user_reader"],
  ] as const) {
    const minted = await createMcpToken(db as unknown as PoolClient, {
      workspaceId,
      userId,
      label: `${who} agent`,
    });
    tokens[who] = minted.accessToken;
  }
});
afterEach(() => restore());

type Credential = { cookie?: string; bearer?: string } | null;

function request(path: string, as: Credential, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (as?.cookie) headers.set("cookie", as.cookie);
  if (as?.bearer !== undefined) headers.set("authorization", `Bearer ${as.bearer}`);
  return new Request(`${HOST}${path}`, { ...init, headers });
}

const session = (who: string): Credential => ({ cookie: cookies[who] });
const bearer = (who: string): Credential => ({ bearer: tokens[who] });

async function download(as: Credential, handle = "acme", method = "GET") {
  return exportWorkspace({
    request: request(`/workspaces/${handle}/export.json`, as, { method }),
    params: { workspaceHandle: handle },
  });
}

describe("workspace export", () => {
  it("downloads workspace details, active owned collections, records and history as private JSON", async () => {
    const response = await download(session("owner"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="acme.workspace.json"',
    );
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const data = await response.json();
    expect(data.workspace).toMatchObject({ id: workspaceId, constitution: "Ship together" });
    expect(data.collections.map((row: { handle: string }) => row.handle)).toEqual([
      "notes",
      "shared",
    ]);
    expect(data.nodes.map((node: { id: string }) => node.id).sort()).toEqual([
      "decision_01A",
      "decision_01B",
      "log_01C",
    ]);
    expect(data.node_versions).toMatchObject([{ payload: { prose: "Earlier decision" } }]);
    expect(data.members).toHaveLength(3);
    expect(data).not.toHaveProperty("chat_conversations");
    expect(JSON.stringify(data)).not.toMatch(/credential|private-notes|deleted-notes/);
  });

  it("includes every batch of a collection with an explicit owner grant", async () => {
    await db.exec(`
      INSERT INTO collection_users (collection_id, user_id, role)
        SELECT 'collection_01PRIVATE0000000000000000', id, 'owner' FROM users WHERE username = 'owner';
      INSERT INTO nodes (id, collection_id, node_type, prose)
        SELECT 'log_batch_' || n, 'collection_01PRIVATE0000000000000000', 'log', 'Log ' || n
          FROM generate_series(1, 75) n;
    `);
    const data = await (await download(session("owner"))).json();
    expect(data.collections).toHaveLength(3);
    const ids = data.nodes.map((node: { id: string }) => node.id);
    expect(new Set(ids).size).toBe(78);
    expect(ids).toContain("log_batch_75");
  });

  it("answers HEAD without starting a streaming export", async () => {
    const response = await download(session("owner"), "acme", "HEAD");
    expect(response.body).toBeNull();
    expect(response.headers.get("Content-Disposition")).toContain("acme.workspace.json");
  });

  it("exports an empty workspace", async () => {
    await db.query("UPDATE collections SET deleted_at = now() WHERE workspace_id = $1", [
      workspaceId,
    ]);
    expect(await (await download(session("owner"))).json()).toMatchObject({
      workspace: { id: workspaceId },
      collections: [],
      nodes: [],
      node_versions: [],
    });
  });

  it("is for a signed-in owner of this workspace only, never a token", async () => {
    expect((await download(null)).status).toBe(401);
    expect((await download(session("writer"))).status).toBe(403);
    expect((await download(session("guest"))).status).toBe(403);
    expect((await download(bearer("owner"))).status).toBe(403);
    expect((await download({ ...session("owner"), ...bearer("owner") })).status).toBe(403);
    expect((await download(session("owner"), "other")).status).toBe(404);
  });
});

describe("bearer auth on the JSON API", () => {
  it("takes an MCP token where it takes a session", async () => {
    const listed = await collections({
      request: request("/api/v1/collections.json", bearer("reader")),
    });
    expect(listed.status).toBe(200);
    expect(
      ((await listed.json()) as { collections: { handle: string }[] }).collections.map(
        (c) => c.handle,
      ),
    ).toEqual(["notes", "private-notes", "shared"]);
    const contract = await authoringContract({
      request: request("/notes/api/authoring-contract.json", bearer("reader")),
      params: { collectionHandle: "notes" },
    });
    expect(contract.status).toBe(200);
  });

  it("answers 401 to a signed-out request, an unknown or revoked token, and never falls back to the cookie", async () => {
    const revoked = await createMcpToken(db as unknown as PoolClient, {
      workspaceId,
      userId: ownerId,
      label: "revoked",
    });
    await revokeMcpToken(db as unknown as PoolClient, {
      tokenId: revoked.tokenId,
      userId: ownerId,
    });
    for (const as of [
      null,
      { bearer: "braino_at_unknown" },
      { bearer: revoked.accessToken },
      { cookie: cookies.owner, bearer: "braino_at_unknown" },
      { cookie: cookies.owner, bearer: "" },
    ]) {
      for (const run of [
        () => whoami({ request: request("/api/v1/whoami.json", as) }),
        () => bootstrap({ request: request("/api/v1/agent-bootstrap.json", as) }),
        () => collections({ request: request("/api/v1/collections.json", as) }),
        () => search({ request: request("/api/v1/search.json?q=decision", as) }),
        () =>
          status({
            request: request("/notes/status.json", as),
            params: { collectionHandle: "notes" },
          }),
        () =>
          snapshot({
            request: request("/api/v1/collections/notes/snapshot.json", as),
            params: { collectionHandle: "notes" },
          }),
        () =>
          collectionById({
            request: request("/api/v1/collections/notes.json", as),
            params: { collectionId: "notes" },
          }),
        () =>
          byId({
            request: request("/by-id/collection_01NOTES000000000000000000", as),
            params: { collectionId: "collection_01NOTES000000000000000000" },
          }),
      ]) {
        expect((await run()).status).toBe(401);
      }
    }
  });

  it("keeps a reader's token from writing", async () => {
    const write = (as: Credential) =>
      changesets({
        request: request("/notes/api/changesets.json", as, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            operations: [{ op: "create", node_type: "log", body: { prose: "Token write" } }],
          }),
        }),
        params: { collectionHandle: "notes" },
      });
    const refused = await write(bearer("reader"));
    expect(refused.status).toBe(403);
    const written = await write(bearer("writer"));
    expect(written.status).toBe(200);
    const recorded = await db.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM changesets WHERE actor = 'user_writer'",
    );
    expect(recorded.rows[0]?.metadata).toMatchObject({ auth: "bearer", client: "writer agent" });
  });
});

describe("collection snapshot", () => {
  const take = (as: Credential, handle = "notes") =>
    snapshot({
      request: request(`/api/v1/collections/${handle}/snapshot.json`, as),
      params: { collectionHandle: handle },
    });

  it("exports the exact retrieval snapshot to a collection owner, by session or owner token", async () => {
    for (const as of [session("owner"), bearer("owner")]) {
      const response = await take(as);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe(
        'attachment; filename="notes.snapshot.json"',
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = (await response.json()) as {
        manifest: { collectionId: string; collectionHandle: string };
      };
      expect(body.manifest).toMatchObject({
        collectionId: "collection_01NOTES000000000000000000",
        collectionHandle: "notes",
      });
      expect(JSON.stringify(body)).not.toContain("collection-credential");
    }
  });

  it("lets a person the collection is shared with as owner export it", async () => {
    await db.query(
      `INSERT INTO collection_users (collection_id, user_id, role)
       VALUES ('collection_01NOTES000000000000000000', 'user_writer', 'owner')`,
    );
    expect((await take(session("writer"))).status).toBe(200);
    // Their token carries their workspace role, a writer's, so it can't.
    expect((await take(bearer("writer"))).status).toBe(403);
  });

  it("does not export for a reader who is not an owner", async () => {
    expect((await take(session("writer"))).status).toBe(403);
    expect((await take(bearer("reader"))).status).toBe(403);
    expect((await take(session("guest"), "shared")).status).toBe(403);
  });

  it("answers 404 for a collection the caller can't read, deleted, or by its id", async () => {
    expect((await take(session("guest"))).status).toBe(404);
    expect((await take(session("outsider"))).status).toBe(404);
    expect((await take(session("owner"), "deleted-notes")).status).toBe(404);
    expect((await take(session("owner"), "collection_01NOTES000000000000000000")).status).toBe(404);
  });
});

describe("whoami", () => {
  const ask = async (as: Credential) =>
    (await whoami({ request: request("/api/v1/whoami.json", as) })).json() as Promise<{
      user_id: string;
      credential: { nickname: string } | null;
      indicator_prefix: string;
      grants: { scope: string; label: string; role: string }[];
    }>;

  it("names the person signed in without a token, with their workspace and shared collections", async () => {
    await db.query(
      `INSERT INTO collection_users (collection_id, user_id, role)
       VALUES ('collection_01SHARED00000000000000000', 'user_reader', 'owner')`,
    );
    const me = await ask(session("reader"));
    expect(me).toMatchObject({
      user_id: "user_reader",
      credential: null,
      indicator_prefix: "[🔮 Braino Rita Reader]",
    });
    expect(me.grants).toEqual([
      { scope: "workspace", id: workspaceId, label: "acme", role: "reader" },
      {
        scope: "collection",
        id: "collection_01SHARED00000000000000000",
        label: "acme/shared",
        role: "owner",
      },
    ]);
  });

  it("describes a token by its label on behalf of its person, with only the token's grant", async () => {
    await db.query(
      `INSERT INTO collection_users (collection_id, user_id, role)
       VALUES ('collection_01SHARED00000000000000000', 'user_reader', 'owner')`,
    );
    const me = await ask(bearer("reader"));
    expect(me.credential).toEqual({
      nickname: "reader agent",
      on_behalf_of_username: "reader",
      indicator_prefix: "[🔮 Braino reader agent on behalf of Rita Reader]",
    });
    expect(me.grants).toEqual([
      { scope: "workspace", id: workspaceId, label: "acme", role: "reader" },
    ]);
  });

  it("lists a guest's shared collection and no workspace", async () => {
    const me = await ask(session("guest"));
    expect(me.grants).toEqual([
      {
        scope: "collection",
        id: "collection_01SHARED00000000000000000",
        label: "acme/shared",
        role: "reader",
      },
    ]);
  });
});

describe("agent bootstrap", () => {
  const ask = async (as: Credential) =>
    (await bootstrap({ request: request("/api/v1/agent-bootstrap.json", as) })).json() as Promise<{
      workspace_constitutions: { constitution: string }[];
      oauth_grant: Record<string, unknown> | null;
      principal: { user_id: string } | null;
      collection_policies: {
        collection_handle: string;
        goal: string;
        policies: { id: string; agent_instruction: string | null }[];
      }[];
    }>;

  it("leads with the constitution and gives the goal and policies of every readable collection", async () => {
    const body = await ask(session("owner"));
    expect(Object.keys(body)[0]).toBe("workspace_constitutions");
    expect(body.workspace_constitutions).toMatchObject([{ constitution: "Ship together" }]);
    expect(body.oauth_grant).toBeNull();
    expect(body.collection_policies).toEqual([
      expect.objectContaining({
        collection_handle: "notes",
        goal: "Decide in the open",
        policies: [
          expect.objectContaining({ id: "policy_01N", agent_instruction: "Cite the decision" }),
        ],
      }),
      expect.objectContaining({ collection_handle: "shared" }),
    ]);
  });

  // Hosted's agent-bootstrap.test.ts: the grant set says which workspaces a
  // token reaches. A token here reaches its one workspace, and lists it.
  it("says a token reaches only the workspace it lists", async () => {
    const body = await ask(bearer("reader"));
    expect(body.principal).toMatchObject({ user_id: "user_reader" });
    expect(body.oauth_grant).toEqual({
      granted_collection_ids: [],
      granted_collection_roles: {},
      granted_workspace_ids: [workspaceId],
      granted_workspace_roles: { [workspaceId]: "reader" },
      grant_type: "regular",
    });
  });

  it("gives a guest only the collection shared with them", async () => {
    const body = await ask(session("guest"));
    expect(body.collection_policies.map((set) => set.collection_handle)).toEqual(["shared"]);
    expect(body.workspace_constitutions).toHaveLength(1);
  });

  it("gives someone with no access nothing", async () => {
    const body = await ask(session("outsider"));
    expect(body.collection_policies).toEqual([]);
    expect(body.workspace_constitutions).toEqual([]);
  });
});

describe("lookup by id", () => {
  const resolve = (as: Credential, id: string) =>
    collectionById({
      request: request(`/api/v1/collections/${id}.json`, as),
      params: { collectionId: id },
    });
  const follow = (as: Credential, id: string, splat = "") =>
    byId({
      request: request(`/by-id/${id}/${splat}?view=graph`, as),
      params: { collectionId: id, "*": splat },
    });

  it("resolves a collection's id or handle to its current handle", async () => {
    for (const id of ["collection_01NOTES000000000000000000", "notes"]) {
      const response = await resolve(bearer("reader"), id);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        collection_id: "collection_01NOTES000000000000000000",
        collection_handle: "notes",
        goal: "Decide in the open",
        workspace_handle: "acme",
        canonical_path: "/notes",
        visibility: "private",
      });
    }
  });

  it("redirects a stable link to the current handle, keeping the rest of the path", async () => {
    const response = await follow(
      session("guest"),
      "collection_01SHARED00000000000000000",
      "decision_01B",
    );
    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe("/shared/decision_01B?view=graph");
  });

  it("tells a missing id from one the caller can't read, but never confirms a private handle", async () => {
    const missing = await resolve(session("guest"), "collection_01NOSUCH0000000000000000");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("No collection");
    const hidden = await resolve(session("guest"), "collection_01NOTES000000000000000000");
    expect(hidden.status).toBe(403);
    expect(await hidden.text()).toContain("Do NOT try to create a second collection");
    expect((await resolve(session("guest"), "notes")).status).toBe(404);
    expect((await follow(session("guest"), "notes")).status).toBe(404);
    expect((await follow(session("guest"), "collection_01NOTES000000000000000000")).status).toBe(
      403,
    );
    expect((await resolve(session("owner"), "collection_01DELETED0000000000000000")).status).toBe(
      404,
    );
  });
});

describe("status.json", () => {
  const read = (as: Credential, handle: string) =>
    status({
      request: request(`/${handle}/status.json`, as),
      params: { collectionHandle: handle },
    });

  it("gives a reader the collection's counts and freshness", async () => {
    const response = await read(bearer("reader"), "notes");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      counts: { notes: Record<string, number>; notes_total: number; policies_total: number };
      last_updated_at: string | null;
    };
    expect(body).toMatchObject({
      status: "ok",
      collection_id: "collection_01NOTES000000000000000000",
      collection_handle: "notes",
    });
    expect(body.counts.notes.decisions).toBe(1);
    expect(body.counts.notes.logs).toBe(1);
    expect(body.counts.notes_total).toBe(2);
    expect(body.counts.policies_total).toBe(1);
    expect(body.last_updated_at).not.toBeNull();
  });

  it("answers 404 for a collection the caller can't read, as for one that doesn't exist", async () => {
    for (const [as, handle] of [
      [session("guest"), "notes"],
      [session("outsider"), "shared"],
      [session("owner"), "deleted-notes"],
      [session("owner"), "nothing"],
    ] as const) {
      const response = await read(as, handle);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ status: "unknown", collection_handle: handle });
    }
  });
});
