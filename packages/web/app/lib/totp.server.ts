import { createHmac, timingSafeEqual } from "node:crypto";
// Authenticator apps (decision_01M644H6QSMTTBBFT0JAR8TEDM): the second factor
// for people who don't use a passkey, next to their email and password. An app
// such as Google Authenticator, 1Password or Authy keeps a secret Braino shows it
// once, as a QR code, and makes a six-digit code from it and the time, a new
// one every 30 seconds (TOTP, RFC 6238, HMAC-SHA1). Setting it up also makes
// ten one-use recovery codes, stored only as hashes.
//
// The secret an account is offered is made from its address and stamp with
// the server's key, so the page and its action make the same one without
// storing it, and a new stamp, after any save, offers a new one. Once a code
// confirms it, it is kept encrypted in authenticator_apps, one per account.
// A code works once: the step it was made for is kept, and no earlier one is
// taken again. Five wrong codes for an account stop codes for it for 15
// minutes, so its million codes can't be tried.
import { withClient } from "@braino/db";
import { msg } from "@braino/shared/i18n";
import { renderSVG } from "uqr";
import { replaceRecoveryCodes, useRecoveryCode } from "./recovery-codes.server";
import { decryptSecret, derivedBytes, encryptSecret } from "./secret-box.server";

const STEP_SECONDS = 30;
const DIGITS = 6;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

export const CODE_FAILED = msg(
  "That code didn't work. Type the newest one from your authenticator app or an unused recovery code.",
);
// LOCK_MINUTES, written out so the sentence is one fixed message to translate.
export const TOO_MANY_CODES = msg("Too many wrong codes. Try again in 15 minutes.");
export const LAST_AUTHENTICATOR = msg("Add a passkey before you remove your authenticator app.");

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** `bytes` in base32 (RFC 4648, unpadded), as authenticator apps take a key. */
export function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

/** The code `secret` makes for the 30-second `step`. */
export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 15;
  const n = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(n).padStart(DIGITS, "0");
}

/** The step `code` was made for, this one or the one either side of it for a
 *  clock that drifts, or null when it is none of them. */
export function matchingStep(secret: Uint8Array, code: string, now = Date.now()): number | null {
  const typed = Buffer.from(code.replace(/\s/g, ""));
  if (!/^\d{6}$/.test(typed.toString())) return null;
  const step = Math.floor(now / 1000 / STEP_SECONDS);
  for (const candidate of [step - 1, step, step + 1]) {
    if (timingSafeEqual(typed, Buffer.from(totpCode(secret, candidate)))) return candidate;
  }
  return null;
}

/** The link an authenticator app reads from the QR code. */
export function totpUri(secret: Uint8Array, email: string): string {
  const query = `secret=${base32(secret)}&issuer=Braino&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
  return `otpauth://totp/Braino:${encodeURIComponent(email)}?${query}`;
}

/** The secret offered to the account `email` names while it carries `stamp`
 *  ("" before it exists). */
export function setupSecret(email: string, stamp: string): Buffer {
  return derivedBytes(`authenticator:${email}:${stamp}`, 20);
}

/** What the page shows to set up an authenticator app: the QR code, as an SVG
 *  image's data URL, and the key to type when the app can't scan. */
export function authenticatorSetup(email: string, stamp: string): { key: string; qr: string } {
  const secret = setupSecret(email, stamp);
  // With the four light modules around it scanners look for.
  const svg = renderSVG(totpUri(secret, email), { border: 4 });
  return {
    key: base32(secret)
      .replace(/(.{4})/g, "$1 ")
      .trim(),
    qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  };
}

type Queryable = {
  query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>;
};

/** Keep `secret`, which a code from `step` just confirmed, as `userId`'s
 *  authenticator app, in place of any they had. */
export async function saveAuthenticator(
  userId: string,
  secret: Uint8Array,
  step: number,
  recoveryCodes: string[],
  c: Queryable,
): Promise<void> {
  await c.query(
    `INSERT INTO authenticator_apps (user_id, secret, last_step) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET secret = excluded.secret, last_step = excluded.last_step, failures = 0,
           failed_at = NULL, created_at = now(), last_used_at = NULL`,
    [userId, encryptSecret(Buffer.from(secret).toString("base64")), step],
  );
  await replaceRecoveryCodes(userId, recoveryCodes, c);
}

/**
 * Whether `code` is a new one from `userId`'s authenticator app, and so proves
 * it is them. No one (null) proves nothing. A wrong or used code counts
 * against the account; a right one clears the count and can't be used again.
 */
async function checkAuthenticatorCode(
  userId: string | null,
  code: string,
  now = Date.now(),
): Promise<{ ok: true } | { error: string }> {
  if (!userId) return { error: CODE_FAILED };
  return withClient(async (c) => {
    const r = await c.query<{ secret: string; last_step: string; locked: boolean }>(
      `SELECT secret, last_step,
              failures >= $2 AND failed_at > now() - make_interval(mins => $3) AS locked
         FROM authenticator_apps WHERE user_id = $1`,
      [userId, MAX_FAILURES, LOCK_MINUTES],
    );
    const app = r.rows[0];
    if (!app) return { error: CODE_FAILED };
    if (app.locked) return { error: TOO_MANY_CODES };
    const secret = Buffer.from(decryptSecret(app.secret), "base64");
    const step = matchingStep(secret, code, now);
    const used =
      step !== null && step > Number(app.last_step)
        ? await c.query(
            `UPDATE authenticator_apps
                SET last_step = $2, failures = 0, failed_at = NULL, last_used_at = now()
              WHERE user_id = $1 AND last_step < $2
             RETURNING user_id`,
            [userId, step],
          )
        : { rows: [] };
    if (used.rows.length > 0) return { ok: true };
    // A count from before the last lock ran out starts again.
    await c.query(
      `UPDATE authenticator_apps
          SET failures = CASE WHEN failed_at > now() - make_interval(mins => $2)
                              THEN failures + 1 ELSE 1 END,
              failed_at = now()
        WHERE user_id = $1`,
      [userId, LOCK_MINUTES],
    );
    return { error: CODE_FAILED };
  });
}

/**
 * Use the second-factor code a person typed: six digits use their
 * authenticator app; every other shape may be one of its recovery codes.
 */
export async function checkSecondFactorCode(
  userId: string | null,
  code: string,
  now = Date.now(),
): Promise<{ ok: true } | { error: string }> {
  if (/^\s*(?:\d\s*){6}$/.test(code)) return checkAuthenticatorCode(userId, code, now);
  return (await useRecoveryCode(userId, code)) ? { ok: true } : { error: CODE_FAILED };
}

/** When `userId` set up their authenticator app and last signed in with it,
 *  or null when they have none. */
export async function authenticatorOf(
  userId: string,
): Promise<{ created_at: Date; last_used_at: Date | null } | null> {
  const r = await withClient((c) =>
    c.query<{ created_at: Date; last_used_at: Date | null }>(
      "SELECT created_at, last_used_at FROM authenticator_apps WHERE user_id = $1",
      [userId],
    ),
  );
  return r.rows[0] ?? null;
}

/**
 * Remove `userId`'s authenticator app while they keep a passkey, and end every
 * session they have (decision_01M64JV7YNX6WXPSS3QRBZBSP7): the one removing
 * it starts again.
 */
export async function removeAuthenticator(
  userId: string,
): Promise<{ removed: true } | { error: string }> {
  const r = await withClient((c) =>
    c.query(
      `WITH gone AS (
         DELETE FROM authenticator_apps
          WHERE user_id = $1 AND EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = $1)
         RETURNING user_id
       )
       UPDATE users SET stamp = gen_random_uuid()::text, updated_at = now()
        WHERE id = $1 AND EXISTS (SELECT 1 FROM gone)
       RETURNING id`,
      [userId],
    ),
  );
  return r.rows.length > 0 ? { removed: true } : { error: LAST_AUTHENTICATOR };
}
