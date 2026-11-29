import { createDecipheriv, createHash } from "node:crypto";
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";

const FORMER_NAME = String.fromCharCode(100, 111, 99, 111);
const FORMER_AAD = Buffer.from(`${FORMER_NAME}:integration-secret:v1`);

type QueryClient = {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

function key(encryptionKey: string): Buffer {
  const normalized = encryptionKey.trim();
  if (normalized.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY is required to migrate integration credentials.");
  }
  return createHash("sha256").update(normalized).digest();
}

function openFormerSecret(sealed: string, encryptionKey: string): string {
  const [version, nonce, tag, encrypted] = sealed.split(".");
  if (version !== "v1" || !nonce || !tag || !encrypted) {
    throw new Error("The former integration credential is invalid.");
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(encryptionKey),
      Buffer.from(nonce, "base64url"),
    );
    decipher.setAAD(FORMER_AAD);
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("A stored integration credential cannot be migrated.");
  }
}

function resealIfFormer(sealed: string, encryptionKey: string): string | null {
  try {
    openIntegrationSecret(sealed, encryptionKey);
    return null;
  } catch {
    return sealIntegrationSecret(openFormerSecret(sealed, encryptionKey), encryptionKey);
  }
}

export async function migrateIntegrationSecretAuthenticationContext(
  client: QueryClient,
  encryptionKey: string | undefined,
): Promise<number> {
  const pluginSecrets = await client.query<{
    installation_id: string;
    name: string;
    value_sealed: string;
  }>(
    `SELECT installation_id, name, value_sealed
       FROM plugin_installation_secrets
      ORDER BY installation_id, name
      FOR UPDATE`,
  );
  const connectors = await client.query<{ id: string; credential_sealed: string }>(
    `SELECT id, credential_sealed
       FROM connector_connections
      WHERE credential_sealed IS NOT NULL
      ORDER BY id
      FOR UPDATE`,
  );
  const githubConnections = await client.query<{
    id: string;
    token_sealed: string | null;
    webhook_secret_sealed: string | null;
  }>(
    `SELECT id, token_sealed, webhook_secret_sealed
       FROM github_connections
      WHERE token_sealed IS NOT NULL OR webhook_secret_sealed IS NOT NULL
      ORDER BY id
      FOR UPDATE`,
  );
  const total =
    pluginSecrets.rows.length +
    connectors.rows.length +
    githubConnections.rows.reduce(
      (count, row) =>
        count + Number(row.token_sealed !== null) + Number(row.webhook_secret_sealed !== null),
      0,
    );
  if (total === 0) return 0;
  if (!encryptionKey) {
    throw new Error("DOCO_ENCRYPTION_KEY is required to migrate integration credentials.");
  }

  let migrated = 0;
  for (const row of pluginSecrets.rows) {
    const resealed = resealIfFormer(row.value_sealed, encryptionKey);
    if (!resealed) continue;
    const updated = await client.query<{ installation_id: string }>(
      `UPDATE plugin_installation_secrets
          SET value_sealed = $3, updated_at = now()
        WHERE installation_id = $1 AND name = $2 AND value_sealed = $4
        RETURNING installation_id`,
      [row.installation_id, row.name, resealed, row.value_sealed],
    );
    if (updated.rows.length !== 1)
      throw new Error("An integration credential changed concurrently.");
    migrated += 1;
  }
  for (const row of connectors.rows) {
    const resealed = resealIfFormer(row.credential_sealed, encryptionKey);
    if (!resealed) continue;
    const updated = await client.query<{ id: string }>(
      `UPDATE connector_connections
          SET credential_sealed = $2
        WHERE id = $1 AND credential_sealed = $3
        RETURNING id`,
      [row.id, resealed, row.credential_sealed],
    );
    if (updated.rows.length !== 1)
      throw new Error("An integration credential changed concurrently.");
    migrated += 1;
  }
  for (const row of githubConnections.rows) {
    for (const column of ["token_sealed", "webhook_secret_sealed"] as const) {
      const sealed = row[column];
      if (!sealed) continue;
      const resealed = resealIfFormer(sealed, encryptionKey);
      if (!resealed) continue;
      const updated = await client.query<{ id: string }>(
        `UPDATE github_connections
            SET ${column} = $2
          WHERE id = $1 AND ${column} = $3
          RETURNING id`,
        [row.id, resealed, sealed],
      );
      if (updated.rows.length !== 1)
        throw new Error("An integration credential changed concurrently.");
      migrated += 1;
    }
  }
  return migrated;
}
