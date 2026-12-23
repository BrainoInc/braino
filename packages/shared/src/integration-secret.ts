import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";
const AAD = Buffer.from("braino:integration-secret:v1");

function key(encryptionKey: string): Buffer {
  const normalized = encryptionKey.trim();
  if (normalized.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY must contain at least 32 characters.");
  }
  return createHash("sha256").update(normalized).digest();
}

export function sealIntegrationSecret(secret: string, encryptionKey: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(encryptionKey), nonce);
  cipher.setAAD(AAD);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return [
    VERSION,
    nonce.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function openIntegrationSecret(sealed: string, encryptionKey: string): string {
  const [version, nonce, tag, encrypted] = sealed.split(".");
  if (version !== VERSION || !nonce || !tag || !encrypted) {
    throw new Error("The encrypted integration credential is invalid.");
  }
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key(encryptionKey),
      Buffer.from(nonce, "base64url"),
    );
    decipher.setAAD(AAD);
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("The encrypted integration credential cannot be opened.");
  }
}

export function brainoPluginGatewayUrl(): string {
  const configured = process.env.BRAINO_PLUGIN_GATEWAY_URL?.trim() || "https://plugins.braino.dev";
  const url = new URL(configured);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("BRAINO_PLUGIN_GATEWAY_URL must be an HTTPS origin.");
  }
  return url.origin;
}

export async function revokeGrant(grant: string) {
  const provider = grant.match(/^brn_oauth_(\w+)_[\w-]{43}$/)?.[1];
  if (!provider) return;
  const result = await fetch(`${brainoPluginGatewayUrl()}/v1/connections/${provider}/revoke`, {
    method: "POST",
    redirect: "error",
    headers: { authorization: `Bearer ${grant}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok && result.status !== 401) throw Error("Gateway unavailable");
}

/** Only revoke a replaced gateway reference. Local keys never leave the instance. */
export async function revokeStoredGrant(
  sealed: string | null,
  key: string | null | undefined,
  replacement?: string | null,
) {
  if (!sealed || !key) return;
  const old = openIntegrationSecret(sealed, key);
  if (old !== replacement) await revokeGrant(old);
}
