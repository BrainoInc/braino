// Recovery codes belong to an authenticator app: setting the app up makes ten
// random codes, shows their plaintext once, and keeps only their hashes. Each
// can stand in for the app once; replacing or removing the app cascades to the
// codes. The short-lived sealed cookie carries the plaintext from the setup
// POST to the save-your-codes step without putting secrets in a URL or database.
// Ported from Hosted Braino's lib/recovery-codes.server.ts.
import { randomBytes } from "node:crypto";
import { withClient } from "@braino/db";
import { safeReturnPath } from "./safe-return-path";
import { openToken, sealToken, tokenDigest } from "./secret-box.server";
import { cookieAttributes, readCookie } from "./session.server";

const CODE_COUNT = 10;
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const COOKIE_NAME = "braino_recovery_codes";
const COOKIE_SECONDS = 15 * 60;

type Queryable = { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> };

/** 80 random bits as four readable base32 groups. */
function recoveryCode(): string {
  let value = BigInt(`0x${randomBytes(10).toString("hex")}`);
  let raw = "";
  for (let i = 0; i < 16; i++) {
    raw = `${CODE_ALPHABET[Number(value & 31n)]}${raw}`;
    value >>= 5n;
  }
  return raw.match(/.{4}/g)?.join("-") ?? raw;
}

export function generateRecoveryCodes(): string[] {
  return Array.from({ length: CODE_COUNT }, recoveryCode);
}

function normalizedCode(code: string): string | null {
  const normalized = code.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z2-7]{16}$/.test(normalized) ? normalized : null;
}

/** Replace every code for `userId`'s app with `codes`, atomically with setup. */
export async function replaceRecoveryCodes(
  userId: string,
  codes: string[],
  c: Queryable,
): Promise<void> {
  if (codes.length !== CODE_COUNT) {
    throw new Error(`An authenticator app needs ${CODE_COUNT} valid recovery codes.`);
  }
  const hashes = codes.map((code) => {
    const normalized = normalizedCode(code);
    if (!normalized) {
      throw new Error(`An authenticator app needs ${CODE_COUNT} valid recovery codes.`);
    }
    return tokenDigest(normalized);
  });
  await c.query("DELETE FROM authenticator_recovery_codes WHERE user_id = $1", [userId]);
  await c.query(
    `INSERT INTO authenticator_recovery_codes (user_id, code_hash)
     SELECT $1, unnest($2::text[])`,
    [userId, hashes],
  );
}

/** Consume `code` for `userId`, or false when it isn't one of their unused codes. */
export async function useRecoveryCode(userId: string | null, code: string): Promise<boolean> {
  const normalized = normalizedCode(code);
  if (!userId || !normalized) return false;
  const used = await withClient((c) =>
    c.query(
      `DELETE FROM authenticator_recovery_codes
        WHERE user_id = $1 AND code_hash = $2
      RETURNING user_id`,
      [userId, tokenDigest(normalized)],
    ),
  );
  return used.rows.length > 0;
}

/** How many of `userId`'s recovery codes are still unused. */
export async function unusedRecoveryCodes(userId: string): Promise<number> {
  const r = await withClient((c) =>
    c.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM authenticator_recovery_codes WHERE user_id = $1",
      [userId],
    ),
  );
  return r.rows[0]?.count ?? 0;
}

interface PendingCodes {
  purpose: "recovery-codes";
  userId: string;
  codes: string[];
  next: string;
}

function isPendingCodes(value: unknown): value is PendingCodes {
  const pending = value as PendingCodes | null;
  return (
    pending?.purpose === "recovery-codes" &&
    typeof pending.userId === "string" &&
    Array.isArray(pending.codes) &&
    pending.codes.length === CODE_COUNT &&
    pending.codes.every((code) => typeof code === "string" && normalizedCode(code) !== null) &&
    typeof pending.next === "string" &&
    safeReturnPath(pending.next) === pending.next
  );
}

/** The short-lived cookie that lets setup show these plaintext codes once. */
export function pendingRecoveryCodesCookie(userId: string, codes: string[], next: string): string {
  const pending: PendingCodes = {
    purpose: "recovery-codes",
    userId,
    codes,
    next: safeReturnPath(next),
  };
  const token = encodeURIComponent(sealToken(pending, COOKIE_SECONDS * 1000));
  return `${COOKIE_NAME}=${token}; ${cookieAttributes()}; Max-Age=${COOKIE_SECONDS}`;
}

export function readPendingRecoveryCodes(request: Request): PendingCodes | null {
  const token = readCookie(request, COOKIE_NAME);
  if (!token) return null;
  const pending = openToken(decodeURIComponent(token));
  return isPendingCodes(pending) ? pending : null;
}

export function clearPendingRecoveryCodesCookie(): string {
  return `${COOKIE_NAME}=; ${cookieAttributes()}; Max-Age=0`;
}
