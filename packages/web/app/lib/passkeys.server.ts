// Passkeys (decision_01M644H6QSMTTBBFT0JAR8TEDM), ported from Hosted Braino: the WebAuthn credentials people sign in
// to Braino with, next to their email and password (decision_01M64JTHX33N5YJG802NW7Q0YD),
// checked by @simplewebauthn/server. They are one of the two second factors;
// authenticator apps (lib/totp.server.ts) are the other.
//
// A ceremony is two requests. /passkey-options makes the challenge and seals
// it, with whose passkey it adds, into a cookie that lasts five minutes; the
// page's action answers it with what the browser's passkey provider signed,
// and only that browser can, since only it holds the cookie. The relying party
// is the host the request came to, so a passkey works only there and a phished
// page's answer names the wrong origin.
//
// Passkeys are discoverable and user verified: the provider offers the ones it
// holds for Braino and asks for a face, a fingerprint or a PIN. No attestation
// is asked for: synced passkeys, Apple's among them, give none, so the
// provider a passkey names (its AAGUID) is a label, never proof.
import { withClient } from "@braino/db";
import { msg } from "@braino/shared/i18n";
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { publicOrigin } from "./public-origin.server";
import { openToken, sealToken } from "./secret-box.server";
import { cookieAttributes, readCookie } from "./session.server";

const CHALLENGE_COOKIE = "braino_passkey";
const CHALLENGE_SECONDS = 5 * 60;

export const CHALLENGE_GONE = msg("That took too long. Try again.");
export const PASSKEY_FAILED = msg("That passkey didn't work for this account. Try again.");
export const LAST_PASSKEY = msg(
  "Add another passkey or an authenticator app before you remove your last passkey.",
);

/** What the challenge cookie seals: the challenge to answer and, when the
 *  ceremony adds a passkey, whose account it goes on. */
interface Challenge {
  purpose: "passkey-challenge";
  challenge: string;
  userId: string | null;
  rpID: string;
  origin: string;
}

function isChallenge(value: unknown): value is Challenge {
  const v = value as Challenge | null;
  return (
    v?.purpose === "passkey-challenge" &&
    typeof v.challenge === "string" &&
    (v.userId === null || typeof v.userId === "string") &&
    typeof v.rpID === "string" &&
    typeof v.origin === "string"
  );
}

interface PasskeyRelyingParty {
  rpID: string;
  origin: string;
}

/**
 * The relying party is this instance's own public origin: BRAINO_PUBLIC_HOST
 * when the operator sets it, as behind a proxy, else the host the request came
 * to (lib/public-origin.server.ts, decision_01M9ZGQHTMAHMRWWKJAF2JNMKE). Every
 * instance is its own relying party, so a passkey made for one instance never
 * signs anyone in to another, and one made for Hosted Braino doesn't move with
 * a workspace that leaves it.
 */
function relyingParty(request: Request): PasskeyRelyingParty {
  const url = new URL(publicOrigin(request));
  return { rpID: url.hostname, origin: url.origin };
}

/** The options a page hands the browser's passkey provider, with the cookie
 *  that holds their challenge. */
function optionsResponse(
  options: { challenge: string },
  userId: string | null,
  party: PasskeyRelyingParty,
): Response {
  const challenge: Challenge = {
    purpose: "passkey-challenge",
    challenge: options.challenge,
    userId,
    ...party,
  };
  const token = encodeURIComponent(sealToken(challenge, CHALLENGE_SECONDS * 1000));
  return Response.json(
    { options },
    {
      headers: {
        "Set-Cookie": `${CHALLENGE_COOKIE}=${token}; ${cookieAttributes()}; Max-Age=${CHALLENGE_SECONDS}`,
        "Cache-Control": "no-store",
      },
    },
  );
}

/** The challenge this browser was given, while it lasts. */
function readChallenge(request: Request): Challenge | null {
  const token = readCookie(request, CHALLENGE_COOKIE);
  const challenge = token ? openToken(decodeURIComponent(token)) : null;
  return isChallenge(challenge) ? challenge : null;
}

/** The Set-Cookie value that ends a ceremony's challenge once it is answered. */
export function clearChallengeCookie(): string {
  return `${CHALLENGE_COOKIE}=; ${cookieAttributes()}; Max-Age=0`;
}

/** Options to use any passkey this host's people have. */
export async function assertionOptions(request: Request): Promise<Response> {
  const party = relyingParty(request);
  const options = await generateAuthenticationOptions({
    rpID: party.rpID,
    userVerification: "required",
  });
  return optionsResponse(options, null, party);
}

/** Options to add a passkey to `account`: its id is the passkey's user
 *  handle, its address the name the provider shows. */
export async function addOptions(
  request: Request,
  account: { userId: string; email: string },
): Promise<Response> {
  const party = relyingParty(request);
  const held = await listPasskeys(account.userId);
  const options = await generateRegistrationOptions({
    rpName: "Braino",
    rpID: party.rpID,
    userName: account.email,
    userID: new TextEncoder().encode(account.userId),
    attestationType: "none",
    excludeCredentials: held.map((p) => ({ id: p.id, transports: p.transports })),
    // Any provider may make it: the device's own (iCloud Keychain on an
    // iPhone, iPad or Mac, which offers itself first), a password manager such
    // as LastPass or 1Password, a phone or a security key. Asking for the
    // device's own alone pinned the attachment to "platform", which left
    // LastPass's prompt with nothing to save.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  return optionsResponse(options, account.userId, party);
}

/** A passkey a provider just made, checked, to store. */
export interface NewPasskey {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  aaguid: string;
  rpID: string;
}

function parse<T>(json: unknown): T | null {
  try {
    return typeof json === "string" ? (JSON.parse(json) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Check the passkey the browser's provider made for this browser's challenge.
 * Returns it with whose account it goes on, or why it can't be added.
 */
export async function verifyNewPasskey(
  request: Request,
  responseJson: unknown,
): Promise<{ userId: string; passkey: NewPasskey } | { error: string }> {
  const challenge = readChallenge(request);
  if (!challenge?.userId) return { error: CHALLENGE_GONE };
  const response = parse<RegistrationResponseJSON>(responseJson);
  if (!response) return { error: PASSKEY_FAILED };
  const { rpID, origin } = challenge;
  try {
    const verified = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
    if (!verified.verified) return { error: PASSKEY_FAILED };
    const { credential, aaguid } = verified.registrationInfo;
    return {
      userId: challenge.userId,
      passkey: {
        id: credential.id,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports ?? [],
        aaguid,
        rpID,
      },
    };
  } catch {
    return { error: PASSKEY_FAILED };
  }
}

/** Store `passkey` on `userId`'s account, with `c` when the caller's query
 *  must see it. */
export async function insertPasskey(
  userId: string,
  passkey: NewPasskey,
  c?: { query: (sql: string, params: unknown[]) => Promise<unknown> },
): Promise<void> {
  const sql = `INSERT INTO passkeys (id, user_id, public_key, counter, transports, aaguid, rp_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`;
  const params = [
    passkey.id,
    userId,
    Buffer.from(passkey.publicKey),
    passkey.counter,
    passkey.transports,
    passkey.aaguid,
    passkey.rpID,
  ];
  if (c) await c.query(sql, params);
  else await withClient((client) => client.query(sql, params));
}

/**
 * Whether the browser answered the challenge it was given with one of
 * `userId`'s passkeys, and so proved it is them. No one (null) proves nothing,
 * though the challenge is still checked first, so CHALLENGE_GONE never says
 * whether anything else was right.
 */
export async function checkPasskey(
  request: Request,
  responseJson: unknown,
  userId: string | null,
): Promise<{ ok: true } | { error: string }> {
  const challenge = readChallenge(request);
  if (!challenge || challenge.userId !== null) return { error: CHALLENGE_GONE };
  const response = parse<AuthenticationResponseJSON>(responseJson);
  if (!response?.id || !userId) return { error: PASSKEY_FAILED };
  const stored = await withClient((c) =>
    c.query<{
      public_key: Uint8Array;
      counter: string;
      transports: string[];
      rp_id: string | null;
    }>(
      "SELECT public_key, counter, transports, rp_id FROM passkeys WHERE id = $1 AND user_id = $2",
      [response.id, userId],
    ),
  );
  const passkey = stored.rows[0];
  if (!passkey) return { error: PASSKEY_FAILED };
  const { rpID, origin } = challenge;
  if (passkey.rp_id && passkey.rp_id !== rpID) return { error: PASSKEY_FAILED };
  try {
    const verified = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: {
        id: response.id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: Number(passkey.counter),
        transports: passkey.transports,
      },
      requireUserVerification: true,
    });
    if (!verified.verified) return { error: PASSKEY_FAILED };
    await withClient((c) =>
      c.query(
        `UPDATE passkeys
            SET counter = $2, last_used_at = now(), rp_id = coalesce(rp_id, $3)
          WHERE id = $1`,
        [response.id, verified.authenticationInfo.newCounter, rpID],
      ),
    );
  } catch {
    return { error: PASSKEY_FAILED };
  }
  return { ok: true };
}

export interface Passkey {
  id: string;
  transports: string[];
  provider: string;
  created_at: Date;
  last_used_at: Date | null;
  rp_id: string | null;
}

/** `userId`'s passkeys, oldest first. */
export async function listPasskeys(userId: string): Promise<Passkey[]> {
  const r = await withClient((c) =>
    c.query<{
      id: string;
      transports: string[];
      aaguid: string;
      created_at: Date;
      last_used_at: Date | null;
      rp_id: string | null;
    }>(
      `SELECT id, transports, aaguid, created_at, last_used_at, rp_id FROM passkeys
        WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
  );
  return r.rows.map(({ aaguid, ...p }) => ({ ...p, provider: passkeyProvider(aaguid) }));
}

/**
 * Remove one of `userId`'s passkeys, never their last second factor (another
 * passkey or their authenticator app stays), and end every session
 * they have (decision_01M64JV7YNX6WXPSS3QRBZBSP7): the one removing it starts again, but a
 * lost device's stays signed out.
 */
export async function removePasskey(
  userId: string,
  passkeyId: string,
): Promise<{ removed: true } | { error: string }> {
  const r = await withClient((c) =>
    c.query(
      `WITH gone AS (
         DELETE FROM passkeys
          WHERE id = $2 AND user_id = $1
            AND (EXISTS (SELECT 1 FROM passkeys o WHERE o.user_id = $1 AND o.id <> $2)
                 OR EXISTS (SELECT 1 FROM authenticator_apps a WHERE a.user_id = $1))
         RETURNING id
       )
       UPDATE users SET stamp = gen_random_uuid()::text, updated_at = now()
        WHERE id = $1 AND EXISTS (SELECT 1 FROM gone)
       RETURNING id`,
      [userId, passkeyId],
    ),
  );
  return r.rows.length > 0 ? { removed: true } : { error: LAST_PASSKEY };
}

// The providers a passkey most often names itself after, from the community
// list at github.com/passkeydeveloper/passkey-authenticator-aaguids.
const PROVIDERS: Record<string, string> = {
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain",
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome on Mac",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  "d3452668-01fd-4c12-926c-83a4204853aa": "Microsoft Password Manager",
  "771b48fd-d3d4-4f74-9232-fc157ab0507a": "Edge on Mac",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": "NordPass",
  "0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6": "Keeper",
  "b78a0a55-6ef8-d246-a042-ba0f6d55050c": "LastPass",
  "50726f74-6f6e-5061-7373-50726f746f6e": "Proton Pass",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
  "fdb141b2-5d84-443e-8a35-4698c205a502": "KeePassXC",
  "f3809540-7f14-49c1-a8b3-8f813b225541": "Enpass",
};

/** The provider a passkey says it came from, or "Passkey" when it names none
 *  Braino knows. */
export function passkeyProvider(aaguid: string): string {
  return PROVIDERS[aaguid.toLowerCase()] ?? "Passkey";
}
