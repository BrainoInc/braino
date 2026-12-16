// Authenticated encryption (AES-256-GCM) for the second factors' secrets and
// for the short-lived tokens the server hands a browser and later trusts: a
// passkey ceremony's challenge and the recovery codes shown once. Ported from
// Hosted Braino's lib/secret-box.server.ts, keyed the way this app reads
// DOCO_ENCRYPTION_KEY: any value of at least 32 characters, whose SHA-256 is
// the AES key (as @braino/shared's integration secrets are), so an instance's
// existing key works unchanged. Only this key can make a token that opens, so
// the encryption is also the signature.
//
// Stored form: `v1:<iv>.<auth tag>.<ciphertext>`, each part base64url.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

const PREFIX = "v1:";
// Bound to this use, so a value sealed here never opens as an integration
// secret, which the same key seals with its own label.
const AAD = Buffer.from("braino:web-secret:v1");

interface KeyEnvironment {
  DOCO_ENCRYPTION_KEY?: string;
}

function rawKey(env: KeyEnvironment): string {
  const value = env.DOCO_ENCRYPTION_KEY?.trim();
  if (!value || value.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY must contain at least 32 characters.");
  }
  return value;
}

function encryptionKey(env: KeyEnvironment): Buffer {
  return createHash("sha256").update(rawKey(env)).digest();
}

export function encryptSecret(plaintext: string, env: KeyEnvironment = process.env): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(env), iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${PREFIX}${[iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".")}`;
}

/** Throws if `stored` was tampered with or encrypted under another key. */
export function decryptSecret(stored: string, env: KeyEnvironment = process.env): string {
  if (!stored.startsWith(PREFIX)) throw new Error("Not an encrypted secret.");
  const [iv, tag, ciphertext] = stored
    .slice(PREFIX.length)
    .split(".")
    .map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !ciphertext) throw new Error("Malformed encrypted secret.");
  // The full 16-byte tag, always: Node otherwise accepts a tag cut down to 4
  // bytes, which would make forging a token a matter of guessing.
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(env), iv, { authTagLength: 16 });
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/** `length` bytes only this server can make from `input`, the same each time
 *  (HKDF-SHA256 under the key), so a value it hands out can be made again
 *  instead of stored. */
export function derivedBytes(
  input: string,
  length: number,
  env: KeyEnvironment = process.env,
): Buffer {
  return Buffer.from(hkdfSync("sha256", rawKey(env), "braino", input, length));
}

/** A token only this server can make: `value` sealed with the key, readable
 *  by `openToken` for `ttlMs`. */
export function sealToken(value: unknown, ttlMs: number, now = Date.now()): string {
  return encryptSecret(JSON.stringify([value, now + ttlMs]));
}

/** The value `sealToken` sealed, or null when the token is forged, tampered
 *  with, sealed under another key, or expired. Throws without a key, so a
 *  misconfigured server fails loudly instead of trusting no one quietly. */
export function openToken(token: string, now = Date.now()): unknown {
  rawKey(process.env);
  try {
    const [value, expiresAt] = JSON.parse(decryptSecret(token)) as unknown[];
    return typeof expiresAt === "number" && now < expiresAt ? value : null;
  } catch {
    return null;
  }
}

/** The form a one-use code takes in the database: its SHA-256, hex. */
export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
