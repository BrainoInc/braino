// Changing the address an account signs in with and is emailed at
// (decision_01M5EA9HVPXG0SF7FVZWCGXSQ1), ported from Hosted Braino's
// lib/account.server.ts and lib/account-email.ts: a link sent to the new
// address, which the account follows, signed in, on /confirm-email. The link
// is a sealed token (lib/secret-box.server.ts) that carries the address it
// replaces, so it works only while that is still the account's. Hosted moves
// the address on its news list too; an open instance keeps none.
import { withClient } from "@braino/db";
import { type Translator, msg } from "@braino/shared/i18n";
import { SIGN_IN_AGAIN } from "./second-factor.server";
import { openToken, sealToken } from "./secret-box.server";
import { sendWorkspaceEmail } from "./workspace-email.server";

const DAY_MS = 24 * 60 * 60_000;

export const EXPIRED_LINK = msg("This link has expired or was already used.");
const EMAIL_TAKEN = msg("That address already has a Braino account.");

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string; message?: string } | null;
  return e?.code === "23505" && (e.constraint ?? e.message ?? "").includes(constraint);
}

export interface EmailChangeLink {
  purpose: "email";
  userId: string;
  from: string | null;
  to: string;
}

/** The change-email link `token` carries, or null when it is no such link or
 *  has expired. Following it is the account's own doing: the route checks that
 *  whoever confirms is signed in as `userId` (2026-10-28 security review). */
export function readEmailChangeLink(token: string): EmailChangeLink | null {
  const link = token ? openToken(token) : null;
  return isEmailChangeLink(link) ? link : null;
}

function isEmailChangeLink(value: unknown): value is EmailChangeLink {
  const v = value as EmailChangeLink | null;
  return (
    v?.purpose === "email" &&
    typeof v.userId === "string" &&
    typeof v.to === "string" &&
    (v.from === null || typeof v.from === "string")
  );
}

/** The email that asks the new address to confirm it (Hosted Braino's
 *  emailChangeEmail, in English as this instance's other emails are). */
export function emailChangeEmail(opts: { url: string; name: string }) {
  const intro = `${opts.name} asked Braino to sign them in with this email address and send their email here from now on.`;
  const after =
    "The link works for a day. Until it's followed, Braino keeps using the old address. If you didn't ask, you can ignore this email.";
  return {
    subject: "Confirm your new Braino email address",
    text: `${intro}\n\nUse this address: ${opts.url}\n\n${after}\n`,
  };
}

/** Email `to` the link that moves `userId`'s account to it, or say why not,
 *  in `t`'s language. `origin` is this instance's public origin. */
export async function requestEmailChange(
  userId: string,
  input: string,
  origin: string,
  t: Translator,
): Promise<{ sent: string } | { error: string }> {
  const to = normalizeEmail(input);
  if (!to) return { error: t("Type an email address.") };
  const r = await withClient((c) =>
    c.query<{ username: string | null; name: string | null; email: string | null }>(
      "SELECT username, name, email FROM users WHERE id = $1 AND deactivated_at IS NULL",
      [userId],
    ),
  );
  const user = r.rows[0];
  if (!user) return { error: t(SIGN_IN_AGAIN) };
  if (user.email?.toLowerCase() === to) return { error: t("That's already your address.") };
  const taken = await withClient((c) =>
    c.query("SELECT 1 FROM users WHERE lower(email) = lower($1)", [to]),
  );
  if (taken.rows.length > 0) return { error: t(EMAIL_TAKEN) };
  const link: EmailChangeLink = { purpose: "email", userId, from: user.email, to };
  const url = `${origin}/confirm-email?token=${encodeURIComponent(sealToken(link, DAY_MS))}`;
  const sent = await sendWorkspaceEmail({
    to,
    ...emailChangeEmail({ url, name: user.name?.trim() || user.username || to }),
  });
  if (!sent.sent) {
    return {
      error: [t("The email to {to} wasn't sent.", { to }), t(sent.error)].join(" "),
    };
  }
  return { sent: to };
}

/** Follow a change-email link: the account signs in with, and is emailed
 *  at, the new address from now on. */
export async function confirmEmailChange(
  token: string,
): Promise<{ userId: string; email: string } | { error: string }> {
  const link = readEmailChangeLink(token);
  if (!link) return { error: EXPIRED_LINK };
  try {
    const updated = await withClient((c) =>
      c.query(
        `UPDATE users SET email = $2, updated_at = now()
          WHERE id = $1 AND email IS NOT DISTINCT FROM $3 AND deactivated_at IS NULL
        RETURNING id`,
        [link.userId, link.to, link.from],
      ),
    );
    if (updated.rows.length === 0) return { error: EXPIRED_LINK };
  } catch (err) {
    if (isUniqueViolation(err, "email")) return { error: EMAIL_TAKEN };
    throw err;
  }
  return { userId: link.userId, email: link.to };
}
