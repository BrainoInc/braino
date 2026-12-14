// One workspace out of a database that holds two, into a database that holds
// none: everything of it arrives exactly, nothing of the other one does, and
// a credential crosses only when asked to, sealed again for the target.
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";
import type { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import {
  WORKSPACE_MOVE_PLAN,
  type WorkspaceMoveManifest,
  type WorkspaceMoveSink,
  type WorkspaceMoveSource,
  exportWorkspace,
  importWorkspace,
  verifyCarriedCredentials,
  verifyWorkspaceMove,
} from "../workspace-move.js";
import { freshDb } from "./fresh-db.js";
import { sharedPeopleSql, workspaceSql } from "./workspace-move-seed.js";

const MIGRATIONS = `
  CREATE TABLE schema_migrations (
    version integer PRIMARY KEY, name text NOT NULL UNIQUE, checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now());
  INSERT INTO schema_migrations (version, name, checksum) VALUES (1, '001_first', 'abc');
`;

class Memory implements WorkspaceMoveSink, WorkspaceMoveSource {
  readonly tables = new Map<string, string[][]>();

  async write(table: string, lines: string[]): Promise<void> {
    this.tables.set(table, [...(this.tables.get(table) ?? []), lines]);
  }

  async *read(table: string): AsyncIterable<string[]> {
    yield* this.tables.get(table) ?? [];
  }

  text(): string {
    return [...this.tables.values()].flat(2).join("\n");
  }
}

const SOURCE_KEY = "the-source-instance-encryption-key-0123456789";
const TARGET_KEY = "the-target-instance-encryption-key-9876543210";
const KEYS = { source: SOURCE_KEY, target: TARGET_KEY };
const SEALED_COLUMNS: [table: string, column: string][] = [
  ["plugin_installation_secrets", "value_sealed"],
  ["connector_connections", "credential_sealed"],
  ["github_connections", "token_sealed"],
  ["github_connections", "webhook_secret_sealed"],
  ["hook_tokens", "token_sealed"],
];

async function sealedValues(db: PGlite, where = ""): Promise<string[]> {
  const values: string[] = [];
  for (const [table, column] of SEALED_COLUMNS) {
    const rows = await db.query<{ value: string }>(
      `SELECT ${column} AS value FROM ${table} t WHERE ${column} IS NOT NULL ${where}`,
    );
    values.push(...rows.rows.map((row) => row.value));
  }
  return values;
}

/** Two workspaces, each credential sealed the way an instance seals it: what
 *  the seed wrote in its place becomes the secret, after "plain:". */
async function source(): Promise<PGlite> {
  const db = await freshDb();
  await db.exec(MIGRATIONS + sharedPeopleSql + workspaceSql("acme") + workspaceSql("other"));
  for (const [table, column] of SEALED_COLUMNS) {
    const rows = await db.query<{ value: string }>(
      `SELECT DISTINCT ${column} AS value FROM ${table}`,
    );
    for (const { value } of rows.rows) {
      await db.query(`UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2`, [
        sealIntegrationSecret(`plain:${value}`, SOURCE_KEY),
        value,
      ]);
    }
  }
  return db;
}

async function target(): Promise<PGlite> {
  const db = await freshDb();
  await db.exec(MIGRATIONS);
  return db;
}

async function moved(
  passwords: "keep" | "drop" = "keep",
  credentials: "carry" | "leave" = "leave",
): Promise<{ from: PGlite; to: PGlite; manifest: WorkspaceMoveManifest; files: Memory }> {
  const from = await source();
  const to = await target();
  const files = new Memory();
  const manifest = await exportWorkspace(from, "acme", files, {
    passwords,
    credentials,
    ...(credentials === "carry" ? { keys: KEYS } : {}),
  });
  await importWorkspace(to, manifest, files);
  return { from, to, manifest, files };
}

async function everyRow(db: PGlite): Promise<string> {
  const tables = await db.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`,
  );
  const rows: string[] = [];
  for (const { name } of tables.rows) {
    const found = await db.query<{ row: string }>(`SELECT t::text AS row FROM "${name}" t`);
    rows.push(...found.rows.map((r) => `${name}: ${r.row}`));
  }
  return rows.join("\n");
}

const count = async (db: PGlite, sql: string) =>
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]?.n;

describe("the workspace move plan", () => {
  it("names every table of the schema, and only those", async () => {
    const db = await freshDb();
    const tables = (
      await db.query<{ name: string }>(
        `SELECT relname AS name FROM pg_class
          WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
            AND NOT relispartition ORDER BY 1`,
      )
    ).rows.map((row) => row.name);
    expect(Object.keys(WORKSPACE_MOVE_PLAN).sort()).toEqual(tables);
  });

  it("leaves behind a table an older release dropped from the schema", async () => {
    const db = await source();
    await db.exec(
      `CREATE TABLE guidance_policies (id text PRIMARY KEY, collection_id text REFERENCES collections(id));
       INSERT INTO guidance_policies SELECT 'old_' || id, id FROM collections;`,
    );
    const files = new Memory();
    const manifest = await exportWorkspace(db, "acme", files, {
      passwords: "keep",
      credentials: "leave",
    });
    expect(manifest.stayed.guidance_policies).toMatch(/dropped/);
    expect(manifest.tables.guidance_policies).toBeUndefined();
    const to = await target();
    await importWorkspace(to, manifest, files);
    expect((await verifyWorkspaceMove(to, manifest)).filter((row) => !row.same)).toEqual([]);
  });

  it("verifies a source whose columns are in another order than the target's", async () => {
    const db = await source();
    // As an upgrade leaves it: a column dropped and added again moves to the end.
    await db.exec(
      `ALTER TABLE collection_summaries RENAME COLUMN model_id TO model_id_old;
       ALTER TABLE collection_summaries ADD COLUMN model_id text;
       UPDATE collection_summaries SET model_id = model_id_old;
       ALTER TABLE collection_summaries DROP COLUMN model_id_old;`,
    );
    const files = new Memory();
    const manifest = await exportWorkspace(db, "acme", files, {
      passwords: "keep",
      credentials: "leave",
    });
    expect(manifest.tables.collection_summaries?.columns.at(-1)).toBe("model_id");
    const to = await target();
    await importWorkspace(to, manifest, files);
    expect((await verifyWorkspaceMove(to, manifest)).filter((row) => !row.same)).toEqual([]);
  });

  it("leaves behind an empty column the schema dropped, and stops if it holds data", async () => {
    const db = await source();
    await db.exec("ALTER TABLE users ADD COLUMN owner_id text");
    const files = new Memory();
    const options = { passwords: "keep", credentials: "leave" } as const;
    const manifest = await exportWorkspace(db, "acme", files, options);
    expect(manifest.tables.users?.columns).not.toContain("owner_id");
    const to = await target();
    await importWorkspace(to, manifest, files);
    expect((await verifyWorkspaceMove(to, manifest)).filter((row) => !row.same)).toEqual([]);
    await db.exec("UPDATE users SET owner_id = 'someone' WHERE id = 'user_both'");
    await expect(exportWorkspace(db, "acme", new Memory(), options)).rejects.toThrow(
      "users.owner_id (1 rows)",
    );
  });

  it("stops at a table it does not name", async () => {
    const db = await source();
    await db.exec("CREATE TABLE later_addition (workspace_id text)");
    await expect(
      exportWorkspace(db, "acme", new Memory(), { passwords: "keep", credentials: "leave" }),
    ).rejects.toThrow("later_addition");
  });
});

describe("moving a workspace", () => {
  it("carries every table's rows exactly and leaves the source as it was", async () => {
    const from = await source();
    const before = await everyRow(from);
    const to = await target();
    const files = new Memory();
    const manifest = await exportWorkspace(from, "acme", files, {
      passwords: "keep",
      credentials: "carry",
      keys: KEYS,
    });
    expect(await everyRow(from)).toBe(before);

    const moving = Object.entries(manifest.tables);
    expect(moving.filter(([, table]) => table.rows === 0).map(([name]) => name)).toEqual([]);
    expect(moving.length + Object.keys(manifest.stayed).length).toBe(
      Object.keys(WORKSPACE_MOVE_PLAN).length,
    );

    const loaded = await importWorkspace(to, manifest, files);
    expect(loaded.rows).toEqual(Object.fromEntries(moving.map(([name, t]) => [name, t.rows])));
    const comparison = await verifyWorkspaceMove(to, manifest);
    expect(comparison.filter((row) => !row.same)).toEqual([]);
    expect(comparison).toHaveLength(moving.length);

    // Values a careless copy bends: a JSON null, a number past 2^53, the
    // smallest and largest floats, microseconds.
    expect(await count(to, "changesets WHERE metadata = 'null'::jsonb")).toBe(1);
    expect(
      (await to.query<{ tokens: string }>("SELECT tokens::text FROM collection_tokens")).rows,
    ).toEqual([{ tokens: "9007199254740993" }]);
    const vector = "SELECT embedding::text AS v FROM embeddings WHERE embedding IS NOT NULL";
    expect((await to.query(vector)).rows).toEqual(
      (await from.query(`${vector} AND collection_id LIKE '%acme%'`)).rows,
    );
    expect(
      (
        await to.query<{ at: string }>(
          "SELECT (at AT TIME ZONE 'UTC')::text AS at FROM audit_events",
        )
      ).rows[0]?.at,
    ).toBe("2026-11-30 23:59:59.123456");
  });

  it("carries nothing of another workspace", async () => {
    const { to, files } = await moved();
    expect(files.text()).not.toMatch(/other/);
    expect(await everyRow(to)).not.toMatch(/other/);
    expect(await count(to, "workspaces")).toBe(1);
    expect(await count(to, "users WHERE id = 'user_stranger'")).toBe(0);
    // A chat that is about no workspace stays with its person at the source.
    expect(await count(to, "chat_conversations")).toBe(1);
  });

  it("carries no credential, and marks each connection to be connected again", async () => {
    const { from, to, files, manifest } = await moved();
    const secret = /plain:|xoxb|secret_notion|refresh_notion|totp-secret|digest-acme|recovery-/;
    expect(files.text()).not.toMatch(secret);
    expect(await everyRow(to)).not.toMatch(secret);
    const held = await sealedValues(from);
    expect(held.length).toBeGreaterThanOrEqual(10);
    for (const value of held) {
      expect(files.text()).not.toContain(value);
      expect(await everyRow(to)).not.toContain(value);
    }
    expect(manifest.credentialsIncluded).toBe(false);
    expect(
      manifest.credentials.map((c) => [c.table, c.column, c.form, c.held, c.carried, c.unreadable]),
    ).toEqual([
      ["connector_connections", "credential_sealed", "sealed", 1, 0, null],
      ["github_connections", "token_sealed", "sealed", 1, 0, null],
      ["github_connections", "webhook_secret_sealed", "sealed", 1, 0, null],
      ["group_chat_installations", "bot_access_token", "foreign", 1, 0, null],
      ["notion_mirrors", "access_token", "foreign", 1, 0, null],
      ["notion_mirrors", "refresh_token", "foreign", 1, 0, null],
      ["plugin_installation_secrets", "value_sealed", "sealed", 1, 0, null],
    ]);
    expect(manifest.tables.plugin_installation_secrets?.rows).toBe(0);
    expect(await count(to, "plugin_installation_secrets")).toBe(0);
    for (const table of [
      "passkeys",
      "authenticator_apps",
      "oauth_clients",
      "oauth_access_tokens",
      "oauth_refresh_tokens",
      "hook_tokens",
    ]) {
      expect(manifest.stayed[table], table).toBeTruthy();
      expect(await count(to, table), table).toBe(0);
    }
    expect(
      (
        await to.query(
          `SELECT (SELECT active FROM connector_connections) AS connector,
                  (SELECT active FROM github_connections) AS github,
                  (SELECT webhook_url FROM github_connections) AS webhook,
                  (SELECT needs_reauth_at IS NOT NULL FROM notion_mirrors) AS notion,
                  (SELECT needs_reauth_at IS NOT NULL FROM google_drive_mirrors) AS drive`,
        )
      ).rows,
    ).toEqual([{ connector: false, github: false, webhook: null, notion: true, drive: true }]);
    // What was copied in from each connection is the workspace's and went.
    expect(await count(to, "notion_pages")).toBe(2);
    expect(await count(to, "group_chat_messages")).toBe(1);
  });

  it("carries each connection's credential sealed again for the target when asked to", async () => {
    const { from, to, files, manifest } = await moved("keep", "carry");
    // Neither the secrets nor what the source sealed them as is in the files.
    expect(files.text()).not.toMatch(/plain:/);
    for (const value of await sealedValues(from)) expect(files.text()).not.toContain(value);

    // The target's own key opens each one, to the secret the source held; the
    // source's key opens none of them.
    const carried = await sealedValues(to);
    expect(carried).toHaveLength(4);
    expect(carried.map((value) => openIntegrationSecret(value, TARGET_KEY)).sort()).toEqual([
      "plain:v1.sealed.acme.connector",
      "plain:v1.sealed.acme.github",
      "plain:v1.sealed.acme.hook",
      "plain:v1.sealed.acme.secret",
    ]);
    for (const value of carried) {
      expect(() => openIntegrationSecret(value, SOURCE_KEY)).toThrow();
    }
    expect(manifest.credentialsIncluded).toBe(true);
    expect(
      manifest.credentials.map((c) => [c.table, c.column, c.held, c.carried, c.unreadable]),
    ).toEqual([
      ["connector_connections", "credential_sealed", 1, 1, 0],
      ["github_connections", "token_sealed", 1, 1, 0],
      ["github_connections", "webhook_secret_sealed", 1, 1, 0],
      ["group_chat_installations", "bot_access_token", 1, 0, null],
      ["notion_mirrors", "access_token", 1, 0, null],
      ["notion_mirrors", "refresh_token", 1, 0, null],
      ["plugin_installation_secrets", "value_sealed", 1, 1, 0],
    ]);
    expect(await verifyCarriedCredentials(to, manifest, TARGET_KEY)).toEqual(
      manifest.credentials
        .filter((c) => c.form === "sealed")
        .map((c) => ({ table: c.table, column: c.column, held: 1, opened: 1 })),
    );
    expect(
      (await verifyCarriedCredentials(to, manifest, SOURCE_KEY)).map((check) => check.opened),
    ).toEqual([0, 0, 0, 0]);
    expect((await verifyWorkspaceMove(to, manifest)).filter((row) => !row.same)).toEqual([]);

    // Each connection arrives as it was, with the webhook GitHub holds for it.
    expect(
      (
        await to.query(
          `SELECT (SELECT active FROM connector_connections) AS connector,
                  (SELECT active FROM github_connections) AS github,
                  (SELECT webhook_id::text FROM github_connections) AS hook,
                  (SELECT webhook_url FROM github_connections) AS webhook,
                  (SELECT name FROM plugin_installation_secrets) AS secret`,
        )
      ).rows,
    ).toEqual([
      {
        connector: true,
        github: true,
        hook: "9007199254740993",
        webhook: "https://source.test/api/v1/github/webhooks/ghconn_acme",
        secret: "api_key",
      },
    ]);

    // What no instance's code would open still stays, and so do the agents'.
    expect(
      (
        await to.query(
          `SELECT (SELECT bot_access_token FROM group_chat_installations) AS bot,
                  (SELECT access_token FROM notion_mirrors) AS notion,
                  (SELECT refresh_token FROM notion_mirrors) AS refresh`,
        )
      ).rows,
    ).toEqual([{ bot: null, notion: "moved:no-credential", refresh: null }]);
    expect(await count(to, "hook_tokens")).toBe(0);
    expect(await everyRow(to)).not.toMatch(/other|xoxb|secret_notion|refresh_notion/);
  });

  it("carries members whole and anyone else history names as a name only", async () => {
    const { to, manifest } = await moved();
    expect(manifest.counts).toEqual({ collections: 6, members: 4, namesOnly: 1 });
    const people = await to.query(
      `SELECT id, email, password_hash IS NOT NULL AS password, data::text AS data,
              superadmin, deactivated_at IS NOT NULL AS deactivated
         FROM users ORDER BY id`,
    );
    expect(people.rows).toEqual([
      {
        id: "user_acme_former",
        email: null,
        password: false,
        data: "{}",
        superadmin: false,
        deactivated: true,
      },
      {
        id: "user_acme_guest",
        email: "guest@acme.test",
        password: true,
        data: "{}",
        superadmin: false,
        deactivated: false,
      },
      {
        id: "user_acme_owner",
        email: "owner@acme.test",
        password: true,
        data: '{"locale": "en"}',
        superadmin: false,
        deactivated: false,
      },
      {
        id: "user_acme_writer",
        email: "writer@acme.test",
        password: false,
        data: "{}",
        superadmin: false,
        deactivated: false,
      },
      {
        id: "user_both",
        email: "both@example.test",
        password: true,
        data: '{"theme": "dark"}',
        superadmin: false,
        deactivated: false,
      },
    ]);
    expect(
      (await to.query("SELECT username, name FROM users WHERE id = 'user_acme_former'")).rows,
    ).toEqual([{ username: "acme-former", name: "Former of acme" }]);
  });

  it("drops every password when asked to", async () => {
    const { to, manifest, files } = await moved("drop");
    expect(manifest.passwordHashesIncluded).toBe(false);
    expect(files.text()).not.toMatch(/scrypt/);
    expect(await count(to, "users WHERE password_hash IS NOT NULL")).toBe(0);
    expect(await count(to, "users WHERE email IS NOT NULL")).toBe(4);
  });

  it("leaves an instance that works: partitions, sequences and a search index to rebuild", async () => {
    const { to } = await moved();
    expect(await count(to, "embedding_vector_queue WHERE operation = 'upsert'")).toBe(1);
    expect((await to.query("SELECT initialized FROM qdrant_record_projection_state")).rows).toEqual(
      [{ initialized: false }],
    );
    // Triggers are back on: a new record is written as on any instance.
    await to.exec(`
      INSERT INTO changesets (collection_id, source) VALUES ('collection_acme_records', 'ui');
      INSERT INTO nodes (id, collection_id, node_type, prose)
        VALUES ('decision_new', 'collection_acme_records', 'decision', 'After the move.');
      INSERT INTO embeddings (collection_id, source, entity_id, model_id, content_hash, chunk_text, embedding)
        VALUES ('collection_acme_records', 'node', 'decision_new', 'voyage-4', 'h', 'After.', '{1}');
    `);
    expect(await count(to, "changesets")).toBe(3);
    expect(await count(to, "qdrant_record_queue WHERE node_id = 'decision_new'")).toBe(1);
    expect(await count(to, "embedding_vector_queue")).toBe(2);
  });
});

describe("what a move refuses", () => {
  it("a target that already holds a workspace", async () => {
    const from = await source();
    const files = new Memory();
    const manifest = await exportWorkspace(from, "acme", files, {
      passwords: "keep",
      credentials: "leave",
    });
    const to = await target();
    await to.exec("INSERT INTO workspaces (id, handle, name) VALUES ('w', 'w', 'W')");
    await expect(importWorkspace(to, manifest, files)).rejects.toThrow("already holds rows");
    expect(await count(to, "users")).toBe(0);
  });

  it("a target whose schema is not the source's", async () => {
    const from = await source();
    const files = new Memory();
    const manifest = await exportWorkspace(from, "acme", files, {
      passwords: "keep",
      credentials: "leave",
    });
    const to = await target();
    await to.exec("INSERT INTO schema_migrations (version, name, checksum) VALUES (2, '002', 'x')");
    await expect(importWorkspace(to, manifest, files)).rejects.toThrow("Start the target on");
  });

  it("an export whose files are not what its manifest says", async () => {
    const from = await source();
    const files = new Memory();
    const manifest = await exportWorkspace(from, "acme", files, {
      passwords: "keep",
      credentials: "leave",
    });
    files.tables.set("nodes", [(files.tables.get("nodes") ?? []).flat().slice(1)]);
    const to = await target();
    await expect(importWorkspace(to, manifest, files)).rejects.toThrow("damaged or incomplete");
    expect(await count(to, "workspaces")).toBe(0);
  });

  it("a workspace whose rows name another workspace's, and says which", async () => {
    const from = await source();
    await from.exec(`
      INSERT INTO edges (id, collection_id, edge_type, from_id, from_node_type, to_id, to_node_type)
        VALUES ('edge_across', 'collection_acme_records', 'supports',
                'decision_acme_1', 'decision', 'decision_other_1', 'decision');
    `);
    const checked = await exportWorkspace(from, "acme", null, {
      passwords: "keep",
      credentials: "leave",
    });
    expect(checked.dangling).toEqual([
      { table: "edges", constraint: "edges_to_fk", parent: "nodes", rows: 1 },
    ]);
    await expect(
      exportWorkspace(from, "acme", new Memory(), { passwords: "keep", credentials: "leave" }),
    ).rejects.toThrow("1 of edges");
  });

  it("carrying credentials without both keys, or with a key that does not open them", async () => {
    const from = await source();
    const carry = { passwords: "keep", credentials: "carry" } as const;
    await expect(exportWorkspace(from, "acme", new Memory(), carry)).rejects.toThrow(
      "both encryption keys",
    );
    const wrong = { source: "not-the-key-the-source-sealed-them-with", target: TARGET_KEY };
    const files = new Memory();
    const refused = await exportWorkspace(from, "acme", files, { ...carry, keys: wrong }).then(
      () => null,
      (error: Error) => error.message,
    );
    expect(refused).toContain("does not open every credential");
    expect(refused).toContain("1 of 1 in connector_connections.credential_sealed");
    for (const value of await sealedValues(from)) expect(refused).not.toContain(value);
    expect(files.tables.size).toBe(0);

    // A check says the same without stopping, and a move says which way.
    const checked = await exportWorkspace(from, "acme", null, {
      passwords: "keep",
      credentials: "leave",
      keys: { source: wrong.source },
    });
    expect(checked.credentials.filter((c) => c.form === "sealed").map((c) => c.unreadable)).toEqual(
      [1, 1, 1, 1],
    );
    await expect(
      exportWorkspace(from, "acme", new Memory(), { passwords: "keep" } as never),
    ).rejects.toThrow('credentials "carry" or "leave"');
  });

  it("names the JSON keys that read like a credential's", async () => {
    const from = await source();
    await from.exec(
      `UPDATE collections SET data = data || '{"nested":[{"installation_token":"x"}]}'
        WHERE id = 'collection_acme_code'`,
    );
    const checked = await exportWorkspace(from, "acme", null, {
      passwords: "keep",
      credentials: "leave",
    });
    expect(checked.credentialLikeKeys).toEqual([
      { table: "collections", column: "data", key: "installation_token", times: 1 },
    ]);
  });
});
