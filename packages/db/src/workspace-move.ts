// Moving one workspace out of a database that holds many and into a database
// of its own: `./braino backup` and `restore` carry a whole instance, this
// carries one workspace's rows.
//
// WORKSPACE_MOVE_PLAN says, for every table of the schema, which of its rows
// are the workspace's, or why none of them go. A table the plan does not name
// stops the export, so a table added to the schema later is never left behind
// by accident (workspace-move.test.ts holds the plan to schema.sql).
//
// What never crosses, whatever the options:
//   - credentials Braino holds for a connection (Slack, GitHub, Notion, Google
//     Drive, plugin secrets): they are sealed with the source's encryption key,
//     which also signs every session there, so the key does not travel, and
//     each connection is connected again from the new instance;
//   - agents' credentials (OAuth tokens, hook tokens): they were issued for
//     the source's address, and every agent connects again to the new one;
//   - second factors (passkeys are bound to the source's domain);
//   - people who are not the workspace's members: someone whose name a moved
//     row still refers to goes as a name only, with no email, no password and
//     no way to sign in.
//
// Rows go as their PostgreSQL text form, one JSON array of strings a row, so a
// value comes back exactly as it left; the manifest keeps each table's count
// and SHA-256, and verifyWorkspaceMove reads the target again to compare.

import { createHash } from "node:crypto";
import type { QueryClient } from "./embeddings.js";

export const WORKSPACE_MOVE_FORMAT = "braino-workspace-move" as const;
export const WORKSPACE_MOVE_VERSION = 1 as const;

/** A SQL condition on the table aliased `t`. `:ws` is the workspace's id,
 *  `:collections` its collections' ids, `:members` its members' ids and
 *  `:users` every person who goes, members or names only. */
type Scope = (t: string) => string;

interface MoveRule {
  /** Which rows are the workspace's. */
  move: Scope;
  /** Columns that go as something other than what they hold: the column's
   *  name, and the SQL that stands in for it (over the alias `t`). */
  set?: Record<string, string>;
  /** Rows several workspaces share, which the target may already hold: a row
   *  already there is left as it is. */
  shared?: true;
}

interface StayRule {
  /** Why no row of this table goes. */
  stay: string;
}

export type WorkspaceMoveRule = MoveRule | StayRule;

export interface WorkspaceMoveOptions {
  /** Whether members keep their password: "keep" carries its hash, so they
   *  sign in to the new instance as they did; "drop" makes each of them set a
   *  new one from an emailed link. */
  passwords: "keep" | "drop";
}

const ofWorkspace: Scope = (t) => `${t}.workspace_id = :ws`;
const ofCollection: Scope = (t) => `${t}.collection_id = ANY(:collections)`;

/** Rows whose `column` names a moved row of `parent`. */
function under(column: string, parent: string, parentColumn = "id"): Scope {
  return (t) =>
    `${t}.${column} IN (SELECT ${t}_p.${parentColumn} FROM ${parent} ${t}_p WHERE ${scopeOf(parent)(`${t}_p`)})`;
}

/** Rows of a team chat (Slack) workspace that is installed for this workspace:
 *  their `workspace_id` is the chat provider's, not Braino's. */
const ofTeamChat: Scope = (t) =>
  `(${t}.provider, ${t}.workspace_id) IN (SELECT ${t}_i.provider, ${t}_i.workspace_id FROM group_chat_installations ${t}_i WHERE ${scopeOf("group_chat_installations")(`${t}_i`)})`;

const INSTANCE = "The instance's own state; the new instance keeps its own.";
const OPERATOR = "The operator's own records about its service, not the workspace's.";
const REBUILT = "Work queued for the search index, which the new instance rebuilds whole.";
const SECOND_FACTOR =
  "A second factor of the source's sign-in; the new instance signs people in by email and password.";
const AGENT_CREDENTIAL =
  "A credential issued for the source's address; each agent connects again to the new one.";
const EPHEMERAL = "A sign-in or authorization in progress, which does not outlive the move.";
const SECRET =
  "Sealed with the source's encryption key, which does not travel; the connection is connected again.";
const INERT_CREDENTIAL = "moved:no-credential";
const CREDENTIAL_LIKE =
  "(secret|password|passwd|api_?key|private_?key|credential|(access|refresh|bot|installation|bearer|auth)_?token|_sealed$)";

const memberOnly = (column: string) => `CASE WHEN t.id = ANY(:members) THEN t.${column} END`;

export const WORKSPACE_MOVE_PLAN: Record<string, WorkspaceMoveRule> = {
  // The workspace, its people and its collections.
  workspaces: { move: (t) => `${t}.id = :ws` },
  workspace_users: { move: ofWorkspace },
  workspace_onboarding: { move: ofWorkspace },
  users: {
    move: (t) => `${t}.id = ANY(:users)`,
    set: {
      email: memberOnly("email"),
      github_login: memberOnly("github_login"),
      password_hash: memberOnly("password_hash"),
      data: "CASE WHEN t.id = ANY(:members) THEN t.data ELSE '{}'::jsonb END",
      deactivated_at:
        "CASE WHEN t.id = ANY(:members) THEN t.deactivated_at ELSE coalesce(t.deactivated_at, now()) END",
      public_profile: "t.id = ANY(:members) AND t.public_profile",
      // Who administers the source says nothing about the new instance.
      superadmin: "false",
    },
  },
  collections: { move: ofWorkspace },
  collection_users: { move: ofCollection },
  collection_summaries: { move: ofCollection },
  collection_summary_failures: { move: ofCollection },
  collection_relationships: { move: ofWorkspace },
  collection_relationship_failures: { move: ofWorkspace },
  collection_tokens: { move: ofCollection },
  collection_perspectives: { move: ofCollection },
  perspectives: { move: under("id", "collection_perspectives", "perspective_id"), shared: true },
  access_requests: {
    move: (t) => `(${ofWorkspace(t)} OR ${ofCollection(t)})`,
  },
  account_links: { move: ofWorkspace },

  // Records, their relationships and their history.
  policies: { move: ofCollection },
  nodes: { move: ofCollection },
  edges: { move: ofCollection },
  changesets: { move: ofCollection },
  node_versions: { move: under("tx_id", "changesets", "tx_id") },
  edge_versions: { move: under("tx_id", "changesets", "tx_id") },
  audit_events: { move: (t) => `(${ofWorkspace(t)} OR ${ofCollection(t)})` },
  query_events: { move: ofWorkspace },
  agent_results: { move: (t) => `${t}.context->>'workspace_id' = :ws` },
  activity_days: { move: (t) => `(${ofWorkspace(t)} OR ${ofCollection(t)})` },
  node_ranks: { move: under("node_id", "nodes") },
  node_ranks_stale: { move: ofCollection },
  node_touches: { move: ofCollection },
  entity_fts_nodes: { move: ofCollection },
  workspace_operations: { move: ofWorkspace },
  workspace_content_usage: { move: ofWorkspace },

  // What search reads. The vectors go with their text, so nothing is embedded
  // again; the index itself (Qdrant) is rebuilt from them.
  embeddings: { move: ofCollection },
  retrieval_documents: { move: ofCollection },
  retrieval_chunks: { move: ofCollection },
  retrieval_entities: { move: ofCollection },
  retrieval_mentions: { move: ofCollection },
  retrieval_relations: { move: ofCollection },
  embedding_vector_queue: { stay: REBUILT },
  qdrant_record_queue: { stay: REBUILT },

  // Chats with the in-page assistant that belong to the workspace.
  chat_conversations: { move: (t) => `(${ofWorkspace(t)} OR ${ofCollection(t)})` },
  chat_messages: { move: under("conversation_id", "chat_conversations") },
  agent_turn_metrics: { move: under("conversation_id", "chat_conversations") },
  chat_attachments: {
    stay: "An upload belongs to a person, not a workspace, and expires after 30 days.",
  },

  // The workspace's newspaper and what watches its agents.
  times_editions: { move: ofWorkspace },
  times_deliveries: { move: ofWorkspace },
  silence_alerts: { move: ofWorkspace },
  disregarded_agents: { move: ofWorkspace },
  hook_copies: { move: ofWorkspace },
  github_authors: { move: ofWorkspace },

  // Connections: what was copied in goes, and so does each connection's row,
  // marked as needing to be connected again; its credential stays.
  plugin_installations: { move: ofWorkspace },
  plugin_artifacts: {
    move: under("digest", "plugin_installations", "artifact_digest"),
    shared: true,
  },
  plugin_installation_secrets: { stay: SECRET },
  plugin_event_deliveries: { move: ofWorkspace },
  workspace_model_plugin_selections: { move: ofWorkspace },
  connector_connections: {
    move: ofWorkspace,
    set: { credential_sealed: "NULL::text", active: "false" },
  },
  connector_documents: { move: under("connection_id", "connector_connections") },
  github_connections: {
    move: ofWorkspace,
    set: {
      token_sealed: "NULL::text",
      webhook_secret_sealed: "NULL::text",
      // The webhook GitHub holds delivers to the source's address.
      webhook_id: "NULL::bigint",
      webhook_url: "NULL::text",
      webhook_created_at: "NULL::timestamptz",
      active: "false",
    },
  },
  github_pull_request_verdicts: { move: under("connection_id", "github_connections") },
  github_webhook_deliveries: { move: under("connection_id", "github_connections") },
  incoming_webhooks: { move: ofCollection },
  incoming_webhook_deliveries: { move: under("webhook_token", "incoming_webhooks", "token") },
  code_files: { move: ofCollection },
  group_chat_installations: {
    move: (t) =>
      `(${t}.braino_workspace_id = :ws OR ${t}.id IN (SELECT ${t}_m.installation_id FROM group_chat_mirrors ${t}_m WHERE ${t}_m.collection_id = ANY(:collections)))`,
    set: { bot_access_token: "NULL::text" },
  },
  group_chat_channel_connections: { move: ofTeamChat },
  group_chat_user_links: { move: ofTeamChat },
  group_chat_conversations: { move: ofTeamChat },
  group_chat_mirrors: { move: ofCollection },
  group_chat_channels: { move: ofCollection },
  group_chat_messages: { move: ofCollection },
  group_chat_members: { move: ofCollection },
  notion_mirrors: {
    move: ofCollection,
    set: {
      access_token: `'${INERT_CREDENTIAL}'`,
      refresh_token: "NULL::text",
      needs_reauth_at: "coalesce(t.needs_reauth_at, now())",
    },
  },
  notion_pages: { move: ofCollection },
  notion_links: { move: ofCollection },
  notion_users: { move: ofCollection },
  google_drive_mirrors: {
    move: ofCollection,
    set: { needs_reauth_at: "coalesce(t.needs_reauth_at, now())" },
  },
  google_drive_roots: { move: ofCollection },
  google_drive_files: { move: ofCollection },
  google_drive_links: { move: ofCollection },

  // How people and agents prove who they are at the source.
  passkeys: { stay: SECOND_FACTOR },
  authenticator_apps: { stay: SECOND_FACTOR },
  authenticator_recovery_codes: { stay: SECOND_FACTOR },
  phone_approvals: { stay: EPHEMERAL },
  password_sign_in_attempts: { stay: INSTANCE },
  oauth_clients: { stay: AGENT_CREDENTIAL },
  oauth_access_tokens: { stay: AGENT_CREDENTIAL },
  oauth_refresh_tokens: { stay: AGENT_CREDENTIAL },
  oauth_authorization_codes: { stay: EPHEMERAL },
  oauth_device_authorizations: { stay: EPHEMERAL },
  hook_tokens: { stay: AGENT_CREDENTIAL },
  hook_briefings: {
    stay: "When each agent's hook last ran against the source; it starts again when the agent connects.",
  },

  // The instance's and the operator's own.
  hosts: { stay: INSTANCE },
  activity_rollup: { stay: INSTANCE },
  background_job_leases: { stay: INSTANCE },
  qdrant_record_projection_state: { stay: INSTANCE },
  marketplace_statistics_source: { stay: INSTANCE },
  tokens_blob: { stay: INSTANCE },
  capture_timings: { stay: OPERATOR },
  openai_usage_log: { stay: OPERATOR },
  feedback_reports: { stay: OPERATOR },
  nps_surveys: { stay: OPERATOR },
  invite_requests: { stay: OPERATOR },
  leads: { stay: OPERATOR },
};

/** Columns that name a person without a foreign key: whoever they name goes
 *  too, as a name, so history still says who did what. */
const PEOPLE_NAMED_WITHOUT_A_KEY: [table: string, column: string][] = [
  ["changesets", "actor"],
  ["node_versions", "actor"],
  ["edge_versions", "actor"],
  ["audit_events", "by_user"],
  ["query_events", "actor"],
  ["agent_results", "actor"],
];

function ruleOf(table: string): WorkspaceMoveRule {
  const rule = WORKSPACE_MOVE_PLAN[table];
  if (!rule) throw new Error(`The workspace move plan does not name the table ${table}.`);
  return rule;
}

function scopeOf(table: string): Scope {
  const rule = ruleOf(table);
  if (!("move" in rule)) throw new Error(`No row of ${table} moves: ${rule.stay}`);
  return rule.move;
}

function setOf(table: string, options: WorkspaceMoveOptions): Record<string, string> {
  const rule = ruleOf(table);
  if (!("move" in rule)) return {};
  const set = { ...(rule.set ?? {}) };
  if (table === "users" && options.passwords === "drop") set.password_hash = "NULL::text";
  return set;
}

// ── The database's own description of itself ─────────────────────────────────

interface Column {
  name: string;
  type: string;
  generated: boolean;
}

interface ForeignKey {
  name: string;
  table: string;
  columns: string[];
  parent: string;
  parentColumns: string[];
}

interface Catalog {
  /** Every table of the schema, with its columns in order. */
  tables: Map<string, Column[]>;
  keys: Map<string, string[]>;
  foreignKeys: ForeignKey[];
  /** Columns a sequence fills: table, column, sequence. */
  sequences: { table: string; column: string; sequence: string }[];
}

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

async function readCatalog(c: QueryClient): Promise<Catalog> {
  const columns = (
    await c.query<{ table_name: string; name: string; type: string; generated: boolean }>(
      `SELECT c.relname AS table_name, a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS type, a.attgenerated <> '' AS generated
         FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND c.relname <> 'schema_migrations'
        ORDER BY c.relname, a.attnum`,
    )
  ).rows;
  const tables = new Map<string, Column[]>();
  for (const row of columns) {
    const list = tables.get(row.table_name) ?? [];
    list.push({ name: row.name, type: row.type, generated: row.generated });
    tables.set(row.table_name, list);
  }

  const keyRows = (
    await c.query<{ table_name: string; columns: string[] }>(
      `SELECT c.relname AS table_name,
              ARRAY(SELECT a.attname::text
                      FROM unnest(i.indkey::int[]) WITH ORDINALITY AS k(attnum, position)
                      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
                     ORDER BY k.position) AS columns
         FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
        WHERE i.indisprimary AND c.relnamespace = 'public'::regnamespace AND NOT c.relispartition`,
    )
  ).rows;

  const foreignKeys = (
    await c.query<ForeignKey>(
      `SELECT k.conname AS name, c.relname AS "table", p.relname AS parent,
              ARRAY(SELECT a.attname::text
                      FROM unnest(k.conkey::int[]) WITH ORDINALITY AS x(attnum, position)
                      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = x.attnum
                     ORDER BY x.position) AS columns,
              ARRAY(SELECT a.attname::text
                      FROM unnest(k.confkey::int[]) WITH ORDINALITY AS x(attnum, position)
                      JOIN pg_attribute a ON a.attrelid = p.oid AND a.attnum = x.attnum
                     ORDER BY x.position) AS "parentColumns"
         FROM pg_constraint k
         JOIN pg_class c ON c.oid = k.conrelid
         JOIN pg_class p ON p.oid = k.confrelid
        WHERE k.contype = 'f' AND c.relnamespace = 'public'::regnamespace
          AND NOT c.relispartition
        ORDER BY c.relname, k.conname`,
    )
  ).rows;

  const sequences = (
    await c.query<{ table: string; column: string; sequence: string | null }>(
      `SELECT c.relname AS "table", a.attname AS "column",
              pg_get_serial_sequence(quote_ident(c.relname), a.attname) AS sequence
         FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND NOT c.relispartition`,
    )
  ).rows.filter((row): row is { table: string; column: string; sequence: string } =>
    Boolean(row.sequence),
  );

  return {
    tables,
    keys: new Map(keyRows.map((row) => [row.table_name, row.columns])),
    foreignKeys,
    sequences,
  };
}

export interface MigrationRecord {
  version: number;
  name: string;
  checksum: string;
}

async function readMigrations(c: QueryClient): Promise<MigrationRecord[]> {
  const present = await c.query<{ present: boolean }>(
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present",
  );
  if (!present.rows[0]?.present) {
    throw new Error("The database has no schema_migrations table; it is not a Braino database.");
  }
  return (
    await c.query<MigrationRecord>(
      "SELECT version, name, checksum FROM schema_migrations ORDER BY version",
    )
  ).rows;
}

// ── Whose rows ───────────────────────────────────────────────────────────────

interface Membership {
  ws: string;
  collections: string[];
  members: string[];
  users: string[];
}

const PLACEHOLDER_TYPES: Record<keyof Membership, string> = {
  ws: "text",
  collections: "text[]",
  members: "text[]",
  users: "text[]",
};

/** Replace `:ws`, `:collections`, `:members` and `:users` with numbered
 *  parameters, passing only the ones the statement uses. */
function bind(sql: string, membership: Membership): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const positions = new Map<string, number>();
  const bound = sql.replace(/(?<!:):(ws|collections|members|users)\b/g, (_, name: string) => {
    let position = positions.get(name);
    if (!position) {
      params.push(membership[name as keyof Membership]);
      position = params.length;
      positions.set(name, position);
    }
    return `$${position}::${PLACEHOLDER_TYPES[name as keyof Membership]}`;
  });
  return { sql: bound, params };
}

async function ids(c: QueryClient, sql: string, membership: Membership): Promise<string[]> {
  const statement = bind(sql, membership);
  return (await c.query<{ id: string }>(statement.sql, statement.params)).rows.map((r) => r.id);
}

function movingTables(catalog: Catalog): string[] {
  const unknown = [...catalog.tables.keys()].filter((table) => !WORKSPACE_MOVE_PLAN[table]);
  if (unknown.length > 0) {
    throw new Error(
      `The workspace move plan does not name these tables, so it cannot say whose their rows are: ${unknown.join(", ")}.`,
    );
  }
  return [...catalog.tables.keys()].filter((table) => "move" in ruleOf(table));
}

async function readMembership(
  c: QueryClient,
  catalog: Catalog,
  workspaceId: string,
  options: WorkspaceMoveOptions,
): Promise<Membership> {
  const membership: Membership = { ws: workspaceId, collections: [], members: [], users: [] };
  membership.collections = await ids(
    c,
    "SELECT id FROM collections WHERE workspace_id = :ws ORDER BY id",
    membership,
  );
  membership.members = await ids(
    c,
    `SELECT user_id AS id FROM workspace_users WHERE workspace_id = :ws
      UNION
     SELECT user_id FROM collection_users WHERE collection_id = ANY(:collections)
      ORDER BY 1`,
    membership,
  );

  // Everyone a moved row names goes too, so no reference is left pointing at
  // nobody: through a foreign key, or as the actor of a change or a query.
  const moving = new Set(movingTables(catalog));
  const named = new Set(membership.members);
  const references: [table: string, column: string][] = [
    ...catalog.foreignKeys
      .filter((key) => key.parent === "users" && key.columns.length === 1 && moving.has(key.table))
      .map((key): [string, string] => [key.table, key.columns[0] as string]),
    ...PEOPLE_NAMED_WITHOUT_A_KEY.filter(([table]) => catalog.tables.has(table)),
  ];
  for (const [table, column] of references) {
    if (table === "users" || column in setOf(table, options)) continue;
    const found = await ids(
      c,
      `SELECT DISTINCT t.${quoted(column)} AS id FROM ${quoted(table)} t
        WHERE ${scopeOf(table)("t")} AND t.${quoted(column)} IS NOT NULL
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = t.${quoted(column)})`,
      membership,
    );
    for (const id of found) named.add(id);
  }
  membership.users = [...named].sort();
  return membership;
}

// ── Reading a table's rows ───────────────────────────────────────────────────

function exportedColumns(catalog: Catalog, table: string): Column[] {
  return (catalog.tables.get(table) ?? []).filter((column) => !column.generated);
}

/** Text of every kind sorts the same way in any database. */
function ordering(catalog: Catalog, table: string): string {
  const key = catalog.keys.get(table) ?? exportedColumns(catalog, table).map((c) => c.name);
  return key.map((column) => `t.${quoted(column)}::text COLLATE "C"`).join(", ");
}

function rowsStatement(
  catalog: Catalog,
  table: string,
  set: Record<string, string>,
): { select: string; from: string } {
  const columns = exportedColumns(catalog, table);
  for (const column of Object.keys(set)) {
    if (!columns.some((c) => c.name === column)) {
      throw new Error(`The workspace move plan sets ${table}.${column}, which does not exist.`);
    }
  }
  const values = columns.map((column) =>
    column.name in set ? `(${set[column.name]})::text` : `t.${quoted(column.name)}::text`,
  );
  return {
    select: `to_jsonb(ARRAY[${values.join(", ")}]::text[])::text AS line`,
    from: `FROM ${quoted(table)} t WHERE ${scopeOf(table)("t")}`,
  };
}

/** One session's text forms, so a value reads the same from any database. */
const TEXT_FORMS = [
  "SET LOCAL TimeZone = 'UTC'",
  "SET LOCAL DateStyle = 'ISO, YMD'",
  "SET LOCAL IntervalStyle = 'postgres'",
  "SET LOCAL extra_float_digits = 3",
  "SET LOCAL bytea_output = 'hex'",
];

const BATCH_ROWS = 500;

interface TableRead {
  rows: number;
  sha256: string;
}

async function readTable(
  c: QueryClient,
  catalog: Catalog,
  table: string,
  membership: Membership,
  set: Record<string, string>,
  onRows?: (lines: string[]) => Promise<void>,
): Promise<TableRead> {
  const statement = rowsStatement(catalog, table, set);
  const hash = createHash("sha256");
  let rows = 0;
  const cursor = bind(
    `DECLARE workspace_move NO SCROLL CURSOR FOR
       SELECT ${statement.select} ${statement.from} ORDER BY ${ordering(catalog, table)}`,
    membership,
  );
  await c.query(cursor.sql, cursor.params);
  try {
    while (true) {
      const batch = (
        await c.query<{ line: string }>(`FETCH FORWARD ${BATCH_ROWS} FROM workspace_move`)
      ).rows.map((row) => row.line);
      if (batch.length === 0) break;
      for (const line of batch) hash.update(line).update("\n");
      rows += batch.length;
      if (onRows) await onRows(batch);
    }
  } finally {
    await c.query("CLOSE workspace_move");
  }
  return { rows, sha256: hash.digest("hex") };
}

// ── Export ───────────────────────────────────────────────────────────────────

export interface WorkspaceMoveTable {
  rows: number;
  sha256: string;
  columns: string[];
  /** Whether the target may already hold some of these rows. */
  shared: boolean;
}

export interface DanglingReference {
  table: string;
  constraint: string;
  parent: string;
  rows: number;
}

export interface WorkspaceMoveManifest {
  format: typeof WORKSPACE_MOVE_FORMAT;
  version: typeof WORKSPACE_MOVE_VERSION;
  exportedAt: string;
  workspace: { id: string; handle: string; name: string };
  postgresVersion: string;
  /** The migrations the source has applied; the target must have the same. */
  migrations: MigrationRecord[];
  options: WorkspaceMoveOptions;
  counts: { collections: number; members: number; namesOnly: number };
  /** Every table that moves, with what went. */
  tables: Record<string, WorkspaceMoveTable>;
  /** Every table that stays, and why. */
  stayed: Record<string, string>;
  /** Moved rows that name a row that does not move. Empty in an export: one
   *  that has any is refused, and `check` lists them. */
  dangling: DanglingReference[];
  /** The embedding models whose vectors go, and how many chunks have no
   *  vector in PostgreSQL and are embedded again by the new instance. */
  embeddings: { model: string; chunks: number; withoutVector: number }[];
  /** Versions of the workspace's records and relationships that were recorded
   *  under a changeset that does not move (one of a collection elsewhere), and
   *  so stay behind. */
  historyLeftBehind: { nodeVersions: number; edgeVersions: number };
  /** JSON keys in moved rows whose name reads like a credential's. The plan
   *  knows the credential columns; this is what it cannot know: a secret
   *  someone kept inside a JSON document. Names and counts only, for a person
   *  to look at before the move. */
  credentialLikeKeys: { table: string; column: string; key: string; times: number }[];
  credentialsIncluded: false;
  passwordHashesIncluded: boolean;
}

export interface WorkspaceMoveSink {
  /** Rows of one table, in order, each a JSON array of strings and nulls. */
  write(table: string, lines: string[]): Promise<void>;
}

export interface ExportWorkspaceOptions extends WorkspaceMoveOptions {
  /** Count and check without reading any row out. */
  checkOnly?: boolean;
  exportedAt?: string;
  onTable?: (table: string, rows: number) => void;
}

async function findWorkspace(
  c: QueryClient,
  handleOrId: string,
): Promise<{ id: string; handle: string; name: string }> {
  const found = await c.query<{ id: string; handle: string; name: string }>(
    "SELECT id, handle, name FROM workspaces WHERE id = $1 OR handle = $1",
    [handleOrId],
  );
  if (found.rows.length !== 1) {
    throw new Error(
      found.rows.length === 0
        ? `No workspace has the id or handle ${handleOrId}.`
        : `${handleOrId} is one workspace's id and another's handle; give the id.`,
    );
  }
  return found.rows[0] as { id: string; handle: string; name: string };
}

/** Moved rows that would point at a row that does not move. */
async function danglingReferences(
  c: QueryClient,
  catalog: Catalog,
  membership: Membership,
  options: WorkspaceMoveOptions,
): Promise<DanglingReference[]> {
  const moving = new Set(movingTables(catalog));
  const dangling: DanglingReference[] = [];
  for (const key of catalog.foreignKeys) {
    if (!moving.has(key.table)) continue;
    const set = setOf(key.table, options);
    if (key.columns.some((column) => column in set)) continue;
    const named = key.columns.map((column) => `t.${quoted(column)} IS NOT NULL`).join(" AND ");
    const matches = key.columns
      .map((column, i) => `p.${quoted(key.parentColumns[i] as string)} = t.${quoted(column)}`)
      .join(" AND ");
    const kept = moving.has(key.parent)
      ? `AND NOT EXISTS (SELECT 1 FROM ${quoted(key.parent)} p WHERE ${matches} AND ${scopeOf(key.parent)("p")})`
      : "";
    const statement = bind(
      `SELECT count(*)::int AS rows FROM ${quoted(key.table)} t
        WHERE ${scopeOf(key.table)("t")} AND ${named} ${kept}`,
      membership,
    );
    const rows = (await c.query<{ rows: number }>(statement.sql, statement.params)).rows[0]?.rows;
    if (rows) dangling.push({ table: key.table, constraint: key.name, parent: key.parent, rows });
  }
  return dangling;
}

/**
 * Read one workspace out of the database `c` is connected to, in one
 * read-only snapshot, so every table is read as of the same moment. Nothing
 * in the source changes.
 */
export async function exportWorkspace(
  c: QueryClient,
  handleOrId: string,
  sink: WorkspaceMoveSink | null,
  options: ExportWorkspaceOptions,
): Promise<WorkspaceMoveManifest> {
  if (options.passwords !== "keep" && options.passwords !== "drop") {
    throw new Error('Say whether members keep their passwords: passwords "keep" or "drop".');
  }
  const checkOnly = options.checkOnly ?? !sink;
  await c.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    for (const statement of TEXT_FORMS) await c.query(statement);
    const workspace = await findWorkspace(c, handleOrId);
    const migrations = await readMigrations(c);
    const catalog = await readCatalog(c);
    const membership = await readMembership(c, catalog, workspace.id, options);

    const dangling = await danglingReferences(c, catalog, membership, options);
    if (dangling.length > 0 && !checkOnly) {
      throw new Error(
        `Rows of this workspace name rows that do not move, so they cannot be loaded: ${dangling
          .map((d) => `${d.rows} of ${d.table} (${d.constraint} to ${d.parent})`)
          .join("; ")}.`,
      );
    }

    const tables: Record<string, WorkspaceMoveTable> = {};
    for (const table of movingTables(catalog)) {
      const columns = exportedColumns(catalog, table).map((column) => column.name);
      const rule = ruleOf(table) as MoveRule;
      let read: TableRead;
      if (checkOnly) {
        const statement = bind(
          `SELECT count(*)::int AS rows ${rowsStatement(catalog, table, {}).from}`,
          membership,
        );
        const counted = await c.query<{ rows: number }>(statement.sql, statement.params);
        read = { rows: counted.rows[0]?.rows ?? 0, sha256: "" };
      } else {
        read = await readTable(c, catalog, table, membership, setOf(table, options), (lines) =>
          (sink as WorkspaceMoveSink).write(table, lines),
        );
      }
      tables[table] = { ...read, columns, shared: rule.shared === true };
      options.onTable?.(table, read.rows);
    }

    const embeddings = catalog.tables.has("embeddings")
      ? await (async () => {
          const statement = bind(
            `SELECT model_id AS model, count(*)::int AS chunks,
                    (count(*) FILTER (WHERE embedding IS NULL))::int AS "withoutVector"
               FROM embeddings t WHERE ${scopeOf("embeddings")("t")}
              GROUP BY model_id ORDER BY model_id`,
            membership,
          );
          return (
            await c.query<{ model: string; chunks: number; withoutVector: number }>(
              statement.sql,
              statement.params,
            )
          ).rows;
        })()
      : [];

    const leftBehind = async (versions: string, entities: string): Promise<number> => {
      const statement = bind(
        `SELECT count(*)::int AS rows FROM ${versions} t JOIN ${entities} e ON e.id = t.entity_id
          WHERE e.collection_id = ANY(:collections) AND NOT (${scopeOf(versions)("t")})`,
        membership,
      );
      return (await c.query<{ rows: number }>(statement.sql, statement.params)).rows[0]?.rows ?? 0;
    };
    const historyLeftBehind = {
      nodeVersions: await leftBehind("node_versions", "nodes"),
      edgeVersions: await leftBehind("edge_versions", "edges"),
    };

    const credentialLikeKeys: WorkspaceMoveManifest["credentialLikeKeys"] = [];
    for (const table of movingTables(catalog)) {
      const set = setOf(table, options);
      for (const column of exportedColumns(catalog, table)) {
        if (column.type !== "jsonb" || column.name in set) continue;
        const statement = bind(
          `SELECT k.key, count(*)::int AS times
             FROM ${quoted(table)} t
            CROSS JOIN LATERAL (
              SELECT found #>> '{}' AS key
                FROM jsonb_path_query(
                  t.${quoted(column.name)},
                  'strict $.** ? (@.type() == "object").keyvalue().key') AS found
            ) k
            WHERE ${scopeOf(table)("t")} AND k.key ~* '${CREDENTIAL_LIKE}'
            GROUP BY k.key ORDER BY k.key`,
          membership,
        );
        const found = await c.query<{ key: string; times: number }>(
          statement.sql,
          statement.params,
        );
        for (const row of found.rows) {
          credentialLikeKeys.push({ table, column: column.name, key: row.key, times: row.times });
        }
      }
    }

    const version = await c.query<{ version: string }>(
      "SELECT current_setting('server_version') AS version",
    );
    await c.query("COMMIT");
    return {
      format: WORKSPACE_MOVE_FORMAT,
      version: WORKSPACE_MOVE_VERSION,
      exportedAt: options.exportedAt ?? new Date().toISOString(),
      workspace,
      postgresVersion: version.rows[0]?.version ?? "",
      migrations,
      options: { passwords: options.passwords },
      counts: {
        collections: membership.collections.length,
        members: membership.members.length,
        namesOnly: membership.users.length - membership.members.length,
      },
      tables,
      stayed: Object.fromEntries(
        [...catalog.tables.keys()]
          .map((table): [string, WorkspaceMoveRule] => [table, ruleOf(table)])
          .filter((entry): entry is [string, StayRule] => "stay" in entry[1])
          .map(([table, rule]) => [table, rule.stay]),
      ),
      dangling,
      embeddings,
      historyLeftBehind,
      credentialLikeKeys,
      credentialsIncluded: false,
      passwordHashesIncluded: options.passwords === "keep",
    };
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

// ── Import ───────────────────────────────────────────────────────────────────

export interface WorkspaceMoveSource {
  /** The rows of one table, in the batches and order they were written. */
  read(table: string): AsyncIterable<string[]>;
}

export interface ImportWorkspaceResult {
  workspace: { id: string; handle: string; name: string };
  /** Rows loaded into each table. */
  rows: Record<string, number>;
  /** Vectors queued for the search index. */
  queuedVectors: number;
}

function sameMigrations(a: MigrationRecord[], b: MigrationRecord[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (row, i) =>
        row.version === b[i]?.version && row.name === b[i]?.name && row.checksum === b[i]?.checksum,
    )
  );
}

async function assertSameShape(
  c: QueryClient,
  catalog: Catalog,
  manifest: WorkspaceMoveManifest,
): Promise<void> {
  const migrations = await readMigrations(c);
  if (!sameMigrations(migrations, manifest.migrations)) {
    const last = (rows: MigrationRecord[]) => rows.at(-1)?.name ?? "none";
    throw new Error(
      `The target's schema is not the source's (target: ${migrations.length} migrations, last ${last(migrations)}; source: ${manifest.migrations.length}, last ${last(manifest.migrations)}). Start the target on the release the source runs, load, then upgrade.`,
    );
  }
  for (const [table, moved] of Object.entries(manifest.tables)) {
    const columns = exportedColumns(catalog, table).map((column) => column.name);
    const missing = moved.columns.filter((column) => !columns.includes(column));
    const extra = columns.filter((column) => !moved.columns.includes(column));
    if (!catalog.tables.has(table) || missing.length > 0 || extra.length > 0) {
      throw new Error(
        `The target's ${table} is not the source's (missing: ${missing.join(", ") || "none"}; extra: ${extra.join(", ") || "none"}).`,
      );
    }
  }
}

/** Every foreign key of the schema, checked by hand: the load runs with
 *  triggers and key checks off, so nothing else has checked them. */
async function brokenReferences(c: QueryClient, catalog: Catalog): Promise<DanglingReference[]> {
  const broken: DanglingReference[] = [];
  for (const key of catalog.foreignKeys) {
    const named = key.columns.map((column) => `t.${quoted(column)} IS NOT NULL`).join(" AND ");
    const matches = key.columns
      .map((column, i) => `p.${quoted(key.parentColumns[i] as string)} = t.${quoted(column)}`)
      .join(" AND ");
    const rows = (
      await c.query<{ rows: number }>(
        `SELECT count(*)::int AS rows FROM ${quoted(key.table)} t
          WHERE ${named} AND NOT EXISTS (SELECT 1 FROM ${quoted(key.parent)} p WHERE ${matches})`,
      )
    ).rows[0]?.rows;
    if (rows) broken.push({ table: key.table, constraint: key.name, parent: key.parent, rows });
  }
  return broken;
}

/**
 * Load an exported workspace into the database `c` is connected to: one that
 * has the source's schema and no workspace yet. All of it lands or none does.
 *
 * Triggers stay off while the rows load, so what the source derived (usage,
 * touches, ranks, history) arrives as it was instead of being derived twice;
 * that needs a superuser, which an instance's own database user is. Every
 * foreign key and every count is then checked before the load commits, and
 * the search index is queued to be rebuilt from the loaded rows.
 */
export async function importWorkspace(
  c: QueryClient,
  manifest: WorkspaceMoveManifest,
  source: WorkspaceMoveSource,
  options: { onTable?: (table: string, rows: number) => void } = {},
): Promise<ImportWorkspaceResult> {
  if (manifest.format !== WORKSPACE_MOVE_FORMAT || manifest.version !== WORKSPACE_MOVE_VERSION) {
    throw new Error("This is not a workspace export this release can load.");
  }
  if (manifest.dangling.length > 0) {
    throw new Error("The export names rows that did not move; it cannot be loaded.");
  }
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL session_replication_role = replica");
    for (const statement of TEXT_FORMS) await c.query(statement);
    const catalog = await readCatalog(c);
    movingTables(catalog);
    await assertSameShape(c, catalog, manifest);

    for (const [table, moved] of Object.entries(manifest.tables)) {
      if (moved.shared) continue;
      const held = await c.query<{ held: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM ${quoted(table)}) AS held`,
      );
      if (held.rows[0]?.held) {
        throw new Error(
          `The target already holds rows in ${table}. A workspace loads only into an instance that has none.`,
        );
      }
    }

    // Collections first: each one's embeddings land in a partition of its own,
    // which the trigger that is off would have made.
    const order = Object.keys(manifest.tables).sort(
      (a, b) => Number(b === "collections") - Number(a === "collections"),
    );
    const rows: Record<string, number> = {};
    for (const table of order) {
      const moved = manifest.tables[table] as WorkspaceMoveTable;
      const types = new Map((catalog.tables.get(table) ?? []).map((c) => [c.name, c.type]));
      const insert = `INSERT INTO ${quoted(table)} (${moved.columns.map(quoted).join(", ")})
        SELECT ${moved.columns.map((column, i) => `(d.line->>${i})::${types.get(column)}`).join(", ")}
          FROM unnest($1::text[]) AS u(line)
         CROSS JOIN LATERAL (SELECT u.line::jsonb AS line) d
        ${moved.shared ? "ON CONFLICT DO NOTHING" : ""}`;
      const hash = createHash("sha256");
      let read = 0;
      for await (const lines of source.read(table)) {
        if (lines.length === 0) continue;
        for (const line of lines) hash.update(line).update("\n");
        read += lines.length;
        await c.query(insert, [lines]);
      }
      if (read !== moved.rows || hash.digest("hex") !== moved.sha256) {
        throw new Error(
          `The export's ${table} is not what its manifest says (${read} rows read, ${moved.rows} expected); the files are damaged or incomplete.`,
        );
      }
      rows[table] = read;
      options.onTable?.(table, read);
      if (table === "collections") {
        await c.query("SELECT embeddings_partition('embeddings', id) FROM collections");
      }
    }

    for (const { table, column, sequence } of catalog.sequences) {
      await c.query(
        `SELECT setval($1::regclass, greatest((SELECT max(${quoted(column)}) FROM ${quoted(table)}), 1))
          WHERE EXISTS (SELECT 1 FROM ${quoted(table)})`,
        [sequence],
      );
    }

    const broken = await brokenReferences(c, catalog);
    if (broken.length > 0) {
      throw new Error(
        `The loaded rows name rows that are not there: ${broken
          .map((b) => `${b.rows} of ${b.table} (${b.constraint} to ${b.parent})`)
          .join("; ")}.`,
      );
    }
    for (const [table, moved] of Object.entries(manifest.tables)) {
      if (moved.shared) continue;
      const held = (
        await c.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM ${quoted(table)}`)
      ).rows[0]?.rows;
      if (held !== moved.rows) {
        throw new Error(`${table} holds ${held} rows after the load; ${moved.rows} were exported.`);
      }
    }
    const workspaces = await c.query<{ id: string }>("SELECT id FROM workspaces");
    if (workspaces.rows.length !== 1 || workspaces.rows[0]?.id !== manifest.workspace.id) {
      throw new Error("The target does not hold exactly the exported workspace after the load.");
    }

    // The search index is a projection of these rows: every vector is queued
    // for it again, and the records' own projection starts over.
    const queued = await c.query<{ queued: number }>(
      `WITH queued AS (
         INSERT INTO embedding_vector_queue
           (collection_id, entity_id, chunk_index, operation, source, model_id,
            content_hash, chunk_text, embedding, queued_at)
         SELECT collection_id, entity_id, chunk_index, 'upsert', source, model_id,
                content_hash, chunk_text, embedding, now()
           FROM embeddings WHERE embedding IS NOT NULL
         ON CONFLICT (collection_id, entity_id, chunk_index) DO UPDATE SET
           operation = EXCLUDED.operation, source = EXCLUDED.source,
           model_id = EXCLUDED.model_id, content_hash = EXCLUDED.content_hash,
           chunk_text = EXCLUDED.chunk_text, embedding = EXCLUDED.embedding,
           queued_at = EXCLUDED.queued_at
         RETURNING 1)
       SELECT count(*)::int AS queued FROM queued`,
    );
    await c.query("DELETE FROM qdrant_record_queue");
    await c.query(
      `UPDATE qdrant_record_projection_state
          SET initialized = false, cursor_collection_id = NULL, cursor_node_id = NULL,
              updated_at = now()
        WHERE singleton = true`,
    );

    await c.query("COMMIT");
    return {
      workspace: manifest.workspace,
      rows,
      queuedVectors: queued.rows[0]?.queued ?? 0,
    };
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

// ── Verify ───────────────────────────────────────────────────────────────────

export interface WorkspaceMoveComparison {
  table: string;
  exported: number;
  held: number;
  /** Whether the target's rows are, value for value, the exported ones. */
  same: boolean;
  shared: boolean;
}

/**
 * Read the workspace back out of the target and compare every table with
 * what was exported: how many rows, and whether their contents are the same.
 * Run it before anyone writes to the new instance; after that, tables differ
 * because people worked.
 */
export async function verifyWorkspaceMove(
  c: QueryClient,
  manifest: WorkspaceMoveManifest,
): Promise<WorkspaceMoveComparison[]> {
  await c.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    for (const statement of TEXT_FORMS) await c.query(statement);
    const catalog = await readCatalog(c);
    // The stand-ins were applied on the way out; here every row reads as it is.
    const asHeld: WorkspaceMoveOptions = { passwords: "keep" };
    const membership = await readMembership(c, catalog, manifest.workspace.id, asHeld);
    const comparison: WorkspaceMoveComparison[] = [];
    for (const [table, moved] of Object.entries(manifest.tables)) {
      const read = await readTable(c, catalog, table, membership, {});
      comparison.push({
        table,
        exported: moved.rows,
        held: read.rows,
        same: read.rows === moved.rows && read.sha256 === moved.sha256,
        shared: moved.shared,
      });
    }
    await c.query("COMMIT");
    return comparison;
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
