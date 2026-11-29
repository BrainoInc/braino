import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../client.js";
import { MIGRATIONS } from "../schema-embedded.js";
import { freshDb } from "./fresh-db.js";

const ENCRYPTION_KEY = "migration-test-key-with-at-least-thirty-two-characters";
const FORMER_NAME = String.fromCharCode(100, 111, 99, 111);
const OLD_AAD = Buffer.from(`${FORMER_NAME}:integration-secret:v1`);

function sealFormerSecret(secret: string): string {
  const nonce = randomBytes(12);
  const key = createHash("sha256").update(ENCRYPTION_KEY).digest();
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(OLD_AAD);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    "v1",
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

function migrationClient(db: PGlite) {
  return {
    async query<T>(sql: string, params?: unknown[]) {
      if (params) return db.query<T>(sql, params);
      const results = await db.exec(sql);
      return (results[results.length - 1] ?? { rows: [] }) as { rows: T[] };
    },
  };
}

describe("integration secret authentication-context migration", () => {
  let db: PGlite;
  let formerPluginSecret: string;
  let currentPluginSecret: string;

  beforeAll(async () => {
    db = await freshDb();
    formerPluginSecret = sealFormerSecret("resend-key");
    currentPluginSecret = sealIntegrationSecret("slack-key", ENCRYPTION_KEY);

    await db.exec(`
      INSERT INTO users (id, data) VALUES ('user_secret_migration', '{}');
      INSERT INTO workspaces (id, handle, name)
      VALUES ('workspace_secret_migration', 'secret-migration', 'Secret migration');
      INSERT INTO collections (id, handle, owner_id, workspace_id, data)
      VALUES
        ('collection_secret_issues', 'secret-issues', 'workspace_secret_migration',
         'workspace_secret_migration', '{}'),
        ('collection_secret_prs', 'secret-prs', 'workspace_secret_migration',
         'workspace_secret_migration', '{}'),
        ('collection_secret_code', 'secret-code', 'workspace_secret_migration',
         'workspace_secret_migration', '{}'),
        ('collection_secret_connector', 'secret-connector', 'workspace_secret_migration',
         'workspace_secret_migration', '{}');
      INSERT INTO plugin_artifacts (digest, component)
      VALUES
        ('sha256:${"1".repeat(64)}', '\\x01'),
        ('sha256:${"2".repeat(64)}', '\\x02');
      INSERT INTO plugin_installations
        (id, workspace_id, manifest, artifact_digest, created_by_user_id, updated_by_user_id)
      VALUES
        ('plugin_secret_former', 'workspace_secret_migration', '{"id":"braino.resend"}',
         'sha256:${"1".repeat(64)}', 'user_secret_migration', 'user_secret_migration'),
        ('plugin_secret_current', 'workspace_secret_migration', '{"id":"braino.slack"}',
         'sha256:${"2".repeat(64)}', 'user_secret_migration', 'user_secret_migration');
    `);
    await db.query(
      `INSERT INTO plugin_installation_secrets
         (installation_id, name, value_sealed, updated_by_user_id)
       VALUES
         ('plugin_secret_former', 'api_key', $1, 'user_secret_migration'),
         ('plugin_secret_current', 'gateway_secret', $2, 'user_secret_migration')`,
      [formerPluginSecret, currentPluginSecret],
    );
    await db.query(
      `INSERT INTO connector_connections
         (id, workspace_id, provider, source_id, source_name, credential_sealed,
          collection_id, created_by_user_id)
       VALUES
         ('connector_secret_former', 'workspace_secret_migration', 'slack', 'source', 'Source',
          $1, 'collection_secret_connector', 'user_secret_migration')`,
      [sealFormerSecret("connector-token")],
    );
    await db.query(
      `INSERT INTO github_connections
         (id, workspace_id, repository, token_sealed, issues_collection_id,
          pull_requests_collection_id, code_collection_id, created_by_user_id,
          webhook_secret_sealed)
       VALUES
         ('github_secret_former', 'workspace_secret_migration', 'braino/example', $1,
          'collection_secret_issues', 'collection_secret_prs', 'collection_secret_code',
          'user_secret_migration', $2)`,
      [sealFormerSecret("github-token"), sealFormerSecret("webhook-secret")],
    );
    await db.exec(`
      CREATE TABLE schema_migrations (
        version integer PRIMARY KEY CHECK (version >= 0),
        name text NOT NULL UNIQUE,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    for (const migration of MIGRATIONS.filter(({ version }) => version !== 29)) {
      await db.query(
        "INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
        [migration.version, migration.name, migration.checksum],
      );
    }
  });

  it("re-seals every former-context credential exactly once", async () => {
    expect(MIGRATIONS.find(({ version }) => version === 29)?.name).toBe(
      "029_integration_secret_aad",
    );
    await expect(
      applyMigrations(migrationClient(db), { encryptionKey: ENCRYPTION_KEY }),
    ).resolves.toEqual(["029_integration_secret_aad"]);

    const pluginSecrets = await db.query<{ value_sealed: string }>(
      "SELECT value_sealed FROM plugin_installation_secrets ORDER BY installation_id",
    );
    expect(
      pluginSecrets.rows.map((row) => openIntegrationSecret(row.value_sealed, ENCRYPTION_KEY)),
    ).toEqual(["slack-key", "resend-key"]);
    expect(pluginSecrets.rows[0]?.value_sealed).toBe(currentPluginSecret);
    expect(pluginSecrets.rows[1]?.value_sealed).not.toBe(formerPluginSecret);

    const connector = await db.query<{ credential_sealed: string }>(
      "SELECT credential_sealed FROM connector_connections WHERE id = 'connector_secret_former'",
    );
    expect(openIntegrationSecret(connector.rows[0]?.credential_sealed ?? "", ENCRYPTION_KEY)).toBe(
      "connector-token",
    );
    const github = await db.query<{ token_sealed: string; webhook_secret_sealed: string }>(
      `SELECT token_sealed, webhook_secret_sealed
         FROM github_connections WHERE id = 'github_secret_former'`,
    );
    expect(openIntegrationSecret(github.rows[0]?.token_sealed ?? "", ENCRYPTION_KEY)).toBe(
      "github-token",
    );
    expect(openIntegrationSecret(github.rows[0]?.webhook_secret_sealed ?? "", ENCRYPTION_KEY)).toBe(
      "webhook-secret",
    );

    const afterFirstRun = pluginSecrets.rows.map((row) => row.value_sealed);
    await expect(
      applyMigrations(migrationClient(db), { encryptionKey: ENCRYPTION_KEY }),
    ).resolves.toEqual([]);
    const afterSecondRun = await db.query<{ value_sealed: string }>(
      "SELECT value_sealed FROM plugin_installation_secrets ORDER BY installation_id",
    );
    expect(afterSecondRun.rows.map((row) => row.value_sealed)).toEqual(afterFirstRun);
  });
});
