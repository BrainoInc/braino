// "Log in with Braino" on an instance: who a central account is here, and
// whether it gets in (decision_01MACH9393GCHD1CE7MZ29QTPZ).
//
// The accounts service says who someone is. This instance alone decides
// whether they get in (decision_01MAC2EM1BEMA53057E774418H): a central account
// nobody here invited is refused, however well it signed in.
//
// A person is recognised by the central account's id, stored beside their
// account here when they join; their email only gets them in the first time
// (decision_01MACDX5XH9FQMYJM64QV46M8W). So someone who lost their central
// account and made a new one with the same email is a stranger here until the
// owner invites them again (decision_01MACB7S1RQTRYE8KM4D9KGAZG).
//
// The caller has already checked the service's signed statement: that it was
// made for this instance, with a verified email and the required sign-in methods.
import { createHash } from "node:crypto";
import type { PoolClient } from "@braino/db";
import { generateUlid, makeEntityId } from "@braino/shared";

export type CentralSignInRefusal =
  | "no_second_factor"
  /** Nobody here invited this person, and no email ending lets them in. */
  | "not_invited"
  /** The invitation they opened is for another email. */
  | "invitation_other_email"
  /** The invitation they opened is used, revoked or expired. */
  | "invitation_gone"
  /** This email's account here belongs to another central account. */
  | "other_central_account"
  /** They were a member once and were removed: only a new invitation lets them back. */
  | "removed";

export class CentralSignInError extends Error {
  constructor(readonly code: CentralSignInRefusal) {
    super(`Log in with Braino refused: ${code}`);
    this.name = "CentralSignInError";
  }
}

export interface CentralAccount {
  /** The accounts service that vouches for them. */
  issuer: string;
  /** Their account's id there. Never their email. */
  subject: string;
  /** An email the service verified. */
  email: string;
  name: string;
  /** Only a managed client can accept these proofs instead of enrolled MFA. */
  emailProof?: "email_signup" | "email_otp";
}

export type CentralAdmission =
  /** A member already known by this central account. */
  | "member"
  /** A member who signed in with their central account for the first time. */
  | "linked"
  /** Joined from an invitation. */
  | "invited"
  /** Joined because their email ends in one the owner listed. */
  | "auto_joined";

/**
 * Mail providers anyone can get an address at. An owner can't list one as an
 * email ending, and none ever lets a person in: "everyone at gmail.com" is
 * everyone (decision_01MAC397XWR4P0RWQ400HPWZVF).
 */
export const PUBLIC_MAIL_PROVIDERS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "web.de",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "fastmail.com",
  "hey.com",
  "tutanota.com",
  "tuta.com",
  "duck.com",
]);

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** The part of an email after its last "@", lowercased; "" when it has none. */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0
    ? ""
    : email
        .slice(at + 1)
        .trim()
        .toLowerCase();
}

/**
 * The email endings an owner typed, as they are stored: lowercased domains,
 * each once. Throws naming the first that is not a domain or that anyone can
 * get an address at.
 */
export function normalizeEmailEndings(input: readonly string[]): string[] {
  const endings: string[] = [];
  for (const raw of input) {
    const ending = raw.trim().toLowerCase().replace(/^@/, "");
    if (!ending) continue;
    if (!DOMAIN.test(ending)) throw new EmailEndingError("invalid", ending);
    if (PUBLIC_MAIL_PROVIDERS.has(ending)) throw new EmailEndingError("public", ending);
    if (!endings.includes(ending)) endings.push(ending);
  }
  return endings;
}

export class EmailEndingError extends Error {
  constructor(
    readonly reason: "invalid" | "public",
    readonly ending: string,
  ) {
    super(`Email ending ${ending} is ${reason}.`);
    this.name = "EmailEndingError";
  }
}

/** Whether `email` ends in one of `endings`: its whole domain, never a part
 *  of one, so "evil-acme.com" and "acme.com.evil.io" are not "acme.com". */
export function emailEndingAdmits(email: string, endings: readonly string[]): boolean {
  const domain = emailDomain(email);
  return domain !== "" && !PUBLIC_MAIL_PROVIDERS.has(domain) && endings.includes(domain);
}

export interface CentralSignInSettings {
  enabled: boolean;
  /** What a self-hosted instance got when its owner turned the option on. The
   *  secret is sealed; the web app opens it. */
  registration: { issuer: string; clientId: string; sealedClientSecret: string } | null;
  emailEndings: string[];
}

export async function getCentralSignInSettings(
  client: PoolClient,
  workspaceId: string,
): Promise<CentralSignInSettings> {
  const found = await client.query<{
    enabled: boolean;
    issuer: string | null;
    client_id: string | null;
    client_secret: string | null;
    email_endings: string[];
  }>(
    `SELECT enabled, issuer, client_id, client_secret, email_endings
       FROM central_sign_in WHERE workspace_id = $1`,
    [workspaceId],
  );
  const row = found.rows[0];
  // On unless the owner turned it off (decision_01MAC3E76HV7W4F1BXPRV2EM8X):
  // without a registration there is still nothing to sign in with.
  if (!row) return { enabled: true, registration: null, emailEndings: [] };
  return {
    enabled: row.enabled,
    registration:
      row.issuer && row.client_id && row.client_secret
        ? { issuer: row.issuer, clientId: row.client_id, sealedClientSecret: row.client_secret }
        : null,
    emailEndings: row.email_endings,
  };
}

export async function setCentralSignInEnabled(
  client: PoolClient,
  workspaceId: string,
  enabled: boolean,
): Promise<void> {
  await client.query(
    `INSERT INTO central_sign_in (workspace_id, enabled) VALUES ($1, $2)
     ON CONFLICT (workspace_id) DO UPDATE SET enabled = $2, updated_at = now()`,
    [workspaceId, enabled],
  );
}

export async function saveCentralSignInRegistration(
  client: PoolClient,
  workspaceId: string,
  registration: { issuer: string; clientId: string; sealedClientSecret: string },
): Promise<void> {
  await client.query(
    `INSERT INTO central_sign_in (workspace_id, enabled, issuer, client_id, client_secret)
     VALUES ($1, true, $2, $3, $4)
     ON CONFLICT (workspace_id) DO UPDATE
       SET enabled = true, issuer = $2, client_id = $3, client_secret = $4, updated_at = now()`,
    [workspaceId, registration.issuer, registration.clientId, registration.sealedClientSecret],
  );
}

/** Store the owner's email endings; throws `EmailEndingError` for one that
 *  can't be listed. Returns them as stored. */
export async function setCentralSignInEmailEndings(
  client: PoolClient,
  workspaceId: string,
  endings: readonly string[],
): Promise<string[]> {
  const normalized = normalizeEmailEndings(endings);
  await client.query(
    `INSERT INTO central_sign_in (workspace_id, email_endings) VALUES ($1, $2)
     ON CONFLICT (workspace_id) DO UPDATE SET email_endings = $2, updated_at = now()`,
    [workspaceId, normalized],
  );
  return normalized;
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A local username for a person whose email was verified by Braino Accounts. */
export function centralUsername(email: string): string {
  return (
    email
      .slice(0, Math.max(0, email.lastIndexOf("@")))
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 30) || "member"
  );
}

/** Add a suffix when the username is already taken. */
async function freeUsername(client: PoolClient, email: string): Promise<string> {
  const base = centralUsername(email);
  for (let n = 1; n < 1000; n += 1) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const taken = await client.query("SELECT 1 FROM users WHERE lower(username) = $1", [candidate]);
    if (!taken.rows[0]) return candidate;
  }
  return `${base}-${generateUlid().toLowerCase()}`;
}

interface InvitationRow {
  id: string;
  email: string;
  role: string;
  write_types: string[];
  expires_at: Date | string;
  consumed_at: Date | string | null;
  revoked_at: Date | string | null;
}

function open(row: InvitationRow, now: Date): boolean {
  return !row.consumed_at && !row.revoked_at && new Date(row.expires_at).getTime() > now.getTime();
}

/**
 * Let a central account in, or refuse it with a `CentralSignInError`. In
 * order:
 *
 * 1. A member already known by this central account's id signs in.
 * 2. A member whose email it is, and who has never signed in with a central
 *    account, is tied to this one from now on.
 * 3. Someone with an open invitation to this email joins with the role it
 *    names. Opening the invitation link is not needed: the invitation went to
 *    that mailbox, and the service proved they hold it.
 * 4. Someone whose email ends in one the owner listed joins as a reader.
 *
 * Everyone else is refused.
 */
export async function admitCentralAccount(
  client: PoolClient,
  input: {
    workspaceId: string;
    account: CentralAccount;
    /** The invitation link they started from, when they did. */
    invitationToken?: string | null;
    now?: Date;
  },
): Promise<{ userId: string; admission: CentralAdmission }> {
  const now = input.now ?? new Date();
  const { issuer, subject } = input.account;
  const email = input.account.email.trim().toLowerCase();
  const name = input.account.name.trim() || email.slice(0, Math.max(0, email.lastIndexOf("@")));

  await client.query("BEGIN");
  try {
    // One admission at a time for an email, so two tabs never make two accounts.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`central_sign_in:${email}`]);

    const known = await client.query<{ user_id: string; member: boolean; active: boolean }>(
      `SELECT e.user_id,
              u.deactivated_at IS NULL AS active,
              EXISTS (SELECT 1 FROM workspace_users wu
                       WHERE wu.user_id = e.user_id AND wu.workspace_id = $3) AS member
         FROM external_identities e JOIN users u ON u.id = e.user_id
        WHERE e.issuer = $1 AND e.subject = $2`,
      [issuer, subject, input.workspaceId],
    );
    const link = known.rows[0];
    // Email verification must never bypass a factor set up on the instance,
    // including the very first time the central identity would be linked.
    if (input.account.emailProof) {
      const protectedMember = await client.query(
        `SELECT 1 FROM users u WHERE (u.id=$1 OR lower(u.email)=$2)
         AND (EXISTS (SELECT 1 FROM passkeys WHERE user_id=u.id)
          OR EXISTS (SELECT 1 FROM authenticator_apps WHERE user_id=u.id)) LIMIT 1`,
        [link?.user_id ?? null, email],
      );
      if (protectedMember.rows.length) throw new CentralSignInError("no_second_factor");
    }
    if (link?.member && link.active) {
      await client.query(
        "UPDATE external_identities SET last_sign_in_at = $3 WHERE issuer = $1 AND subject = $2",
        [issuer, subject, now.toISOString()],
      );
      await client.query("COMMIT");
      return { userId: link.user_id, admission: "member" };
    }

    const byEmail = await client.query<{
      id: string;
      active: boolean;
      member: boolean;
      other_subject: string | null;
    }>(
      `SELECT u.id, u.deactivated_at IS NULL AS active,
              EXISTS (SELECT 1 FROM workspace_users wu
                       WHERE wu.user_id = u.id AND wu.workspace_id = $2) AS member,
              (SELECT e.subject FROM external_identities e
                WHERE e.user_id = u.id AND e.issuer = $3) AS other_subject
         FROM users u WHERE lower(u.email) = $1 FOR UPDATE OF u`,
      [email, input.workspaceId, issuer],
    );
    const existing = byEmail.rows[0] ?? null;

    if (existing?.member && existing.active) {
      // Already a member under another central account: the email alone never
      // moves an account from one central account to another.
      if (existing.other_subject && existing.other_subject !== subject) {
        throw new CentralSignInError("other_central_account");
      }
      await client.query(
        `INSERT INTO external_identities (issuer, subject, user_id, linked_at, last_sign_in_at)
         VALUES ($1, $2, $3, $4, $4)`,
        [issuer, subject, existing.id, now.toISOString()],
      );
      await client.query("COMMIT");
      return { userId: existing.id, admission: "linked" };
    }

    let invitation: InvitationRow | null = null;
    if (input.invitationToken) {
      const found = await client.query<InvitationRow>(
        `SELECT id, email, role, write_types, expires_at, consumed_at, revoked_at
           FROM account_links
          WHERE token_hash = $1 AND kind = 'workspace_invitation' AND workspace_id = $2
          FOR UPDATE`,
        [digest(input.invitationToken), input.workspaceId],
      );
      const row = found.rows[0];
      if (!row || !open(row, now)) throw new CentralSignInError("invitation_gone");
      if (row.email.trim().toLowerCase() !== email) {
        throw new CentralSignInError("invitation_other_email");
      }
      invitation = row;
    } else {
      const found = await client.query<InvitationRow>(
        `SELECT id, email, role, write_types, expires_at, consumed_at, revoked_at
           FROM account_links
          WHERE kind = 'workspace_invitation' AND workspace_id = $1 AND lower(email) = $2
            AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > $3
          ORDER BY created_at DESC LIMIT 1
          FOR UPDATE`,
        [input.workspaceId, email, now.toISOString()],
      );
      invitation = found.rows[0] ?? null;
    }

    let role: string;
    let writeTypes: string[];
    let admission: CentralAdmission;
    if (invitation) {
      role = invitation.role;
      writeTypes = invitation.write_types;
      admission = "invited";
    } else {
      const settings = await getCentralSignInSettings(client, input.workspaceId);
      if (!emailEndingAdmits(email, settings.emailEndings)) {
        throw new CentralSignInError("not_invited");
      }
      // An email ending is a standing invite to people the owner hasn't met,
      // never a way back for someone the owner removed.
      if (existing) throw new CentralSignInError("removed");
      role = "reader";
      writeTypes = [];
      admission = "auto_joined";
    }

    let userId: string;
    if (existing) {
      // They had an account here once and come back by invitation with a
      // central account: what they signed in with before no longer does.
      userId = existing.id;
      await client.query(
        `UPDATE users SET password_hash = NULL, stamp = gen_random_uuid()::text,
                          name = coalesce(nullif(btrim(name), ''), $2),
                          deactivated_at = NULL, updated_at = $3
          WHERE id = $1`,
        [userId, name, now.toISOString()],
      );
      await client.query("DELETE FROM passkeys WHERE user_id = $1", [userId]);
      await client.query("DELETE FROM authenticator_apps WHERE user_id = $1", [userId]);
      await client.query("DELETE FROM external_identities WHERE user_id = $1 AND issuer = $2", [
        userId,
        issuer,
      ]);
    } else {
      userId = makeEntityId("user", generateUlid());
      await client.query(
        `INSERT INTO users (id, username, name, email, password_hash, data, created_at, updated_at)
         VALUES ($1, $2, $3, $4, NULL, '{}'::jsonb, $5, $5)`,
        [userId, await freeUsername(client, email), name, email, now.toISOString()],
      );
    }
    // A central account that was tied to another account here (one since
    // removed or deactivated) is this person's now.
    await client.query("DELETE FROM external_identities WHERE issuer = $1 AND subject = $2", [
      issuer,
      subject,
    ]);
    await client.query(
      `INSERT INTO external_identities (issuer, subject, user_id, linked_at, last_sign_in_at)
       VALUES ($1, $2, $3, $4, $4)`,
      [issuer, subject, userId, now.toISOString()],
    );
    await client.query(
      `INSERT INTO workspace_users (workspace_id, user_id, role, write_types, joined_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [input.workspaceId, userId, role, writeTypes, now.toISOString()],
    );
    await client.query(
      `INSERT INTO workspace_onboarding (workspace_id, user_id, joined_as)
       VALUES ($1, $2, 'invitee') ON CONFLICT DO NOTHING`,
      [input.workspaceId, userId],
    );
    if (invitation) {
      await client.query("UPDATE account_links SET consumed_at = $2 WHERE id = $1", [
        invitation.id,
        now.toISOString(),
      ]);
    }
    await client.query("COMMIT");
    return { userId, admission };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
