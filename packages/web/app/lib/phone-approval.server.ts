import { randomBytes } from "node:crypto";
import { withClient } from "@braino/db";
import { type Translator, msg } from "@braino/shared/i18n";
import { renderSVG } from "uqr";
import { checkPasskey } from "./passkeys.server";
import { publicOrigin } from "./public-origin.server";
import { openToken, sealToken } from "./secret-box.server";

/**
 * Ported from Hosted Braino's lib/phone-approval.server.ts. Hosted names the
 * place a sign-in comes from by the city its host guesses from the IP address;
 * an open instance has no such guess, so `place` stays null and the phone's
 * page names the browser alone.
 *
 * Approving a sign-in from a phone (Alexander Torrenegra, 2026-11-06, signing
 * in on a remote computer with neither his passkey nor the Bluetooth the
 * browser's own phone option needs). /sign-in/confirm, on a computer that just
 * took the password, shows a QR code: a plain link to /sign-in/approve naming
 * this approval's code. The phone opens it and approves with its own passkey
 * for the account, and the computer, which asks /sign-in/phone every few
 * seconds, then finishes signing in with the token only it was given.
 *
 * Nothing checks that the phone is near the computer, as the browser's
 * Bluetooth option does, so only a browser that took the right password can
 * start one, and the phone's page names the browser it comes from.
 */

const APPROVAL_MS = 5 * 60_000;

export const APPROVAL_GONE = msg("That code expired. Show a new one.");

/** What the computer that showed the code holds to finish signing in with it. */
interface ApprovalToken {
  purpose: "phone-approval";
  code: string;
  user: string;
}

function readToken(token: string): ApprovalToken | null {
  const value = token ? (openToken(token) as ApprovalToken | null) : null;
  return value?.purpose === "phone-approval" &&
    typeof value.code === "string" &&
    typeof value.user === "string"
    ? value
    : null;
}

/** The oldest moment a row still counts from. */
function since(): Date {
  return new Date(Date.now() - APPROVAL_MS);
}

/** "Chrome on Windows": the browser and system a user agent names, in `t`'s
 *  language. */
export function browserName(userAgent: string, t: Translator): string {
  const browser = /Edg(A|iOS)?\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Firefox\/|FxiOS\//.test(userAgent)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : null;
  const system = /iPhone/.test(userAgent)
    ? msg("an iPhone")
    : /iPad/.test(userAgent)
      ? msg("an iPad")
      : /Android/.test(userAgent)
        ? "Android"
        : /CrOS/.test(userAgent)
          ? "ChromeOS"
          : /Windows/.test(userAgent)
            ? "Windows"
            : /Macintosh/.test(userAgent)
              ? msg("a Mac")
              : /Linux/.test(userAgent)
                ? "Linux"
                : null;
  if (browser && system) return t("{browser} on {system}", { browser, system: t(system) });
  return browser ?? (system ? t(system) : t("an unknown browser"));
}

/** What the computer shows: the QR code, as an SVG image's data URL, of the
 *  link the phone opens, and the token it asks after the approval with. */
export interface PhoneCode {
  link: string;
  qr: string;
  token: string;
}

/** Start an approval for `userId`, whose password this browser just took. */
export async function startApproval(request: Request, userId: string): Promise<PhoneCode> {
  const code = randomBytes(16).toString("base64url");
  await withClient(async (c) => {
    await c.query("DELETE FROM phone_approvals WHERE created_at <= $1", [since()]);
    await c.query(
      // The browser's user agent, named in the language of the phone that
      // reads it (pendingApproval).
      `INSERT INTO phone_approvals (code, user_id, browser, place, created_at)
       VALUES ($1, $2, $3, NULL, $4)`,
      [code, userId, request.headers.get("user-agent") ?? "", new Date(Date.now())],
    );
  });
  const link = `${publicOrigin(request)}/sign-in/approve?code=${code}`;
  const token: ApprovalToken = { purpose: "phone-approval", code, user: userId };
  return {
    link,
    // With the four light modules around it scanners look for.
    qr: `data:image/svg+xml;base64,${Buffer.from(renderSVG(link, { border: 4 })).toString("base64")}`,
    token: sealToken(token, APPROVAL_MS),
  };
}

/** What the phone shows before approving: whose sign-in, from where. */
export interface PendingApproval {
  email: string;
  browser: string;
  place: string | null;
}

async function pendingRow(code: string): Promise<(PendingApproval & { userId: string }) | null> {
  if (!code) return null;
  const r = await withClient((c) =>
    c.query<{ user_id: string; email: string; browser: string; place: string | null }>(
      `SELECT a.user_id, u.email, a.browser, a.place
         FROM phone_approvals a JOIN users u ON u.id = a.user_id
        WHERE a.code = $1 AND a.approved_at IS NULL AND a.created_at > $2
          AND u.deactivated_at IS NULL`,
      [code, since()],
    ),
  );
  const row = r.rows[0];
  return row
    ? { userId: row.user_id, email: row.email, browser: row.browser, place: row.place }
    : null;
}

/** Whether `code` names a sign-in waiting for the phone: what lets the phone,
 *  which took no password, start the passkey ceremony that approves it. */
export async function isPendingApproval(code: string): Promise<boolean> {
  return (await pendingRow(code)) !== null;
}

/** The sign-in `code` names, while it waits for the phone, or null; its
 *  browser named in `t`'s language. */
export async function pendingApproval(
  code: string,
  t: Translator,
): Promise<PendingApproval | null> {
  const row = await pendingRow(code);
  return row ? { email: row.email, browser: browserName(row.browser, t), place: row.place } : null;
}

/** Approve the sign-in `code` names with the passkey the phone just signed
 *  with, which must be one of that account's. */
export async function approveSignIn(
  request: Request,
  code: string,
  responseJson: unknown,
): Promise<{ approved: true } | { error: string }> {
  const pending = await pendingRow(code);
  if (!pending) return { error: APPROVAL_GONE };
  const used = await checkPasskey(request, responseJson, pending.userId);
  if ("error" in used) return used;
  const r = await withClient((c) =>
    c.query(
      `UPDATE phone_approvals SET approved_at = now()
        WHERE code = $1 AND approved_at IS NULL AND created_at > $2
       RETURNING code`,
      [code, since()],
    ),
  );
  return r.rows.length ? { approved: true } : { error: APPROVAL_GONE };
}

/** Whether the phone has approved the sign-in `token` names: waiting, approved,
 *  or gone (expired, taken, or no such token). */
export async function approvalStatus(token: string): Promise<"waiting" | "approved" | "gone"> {
  const held = readToken(token);
  if (!held) return "gone";
  const r = await withClient((c) =>
    c.query<{ approved: boolean }>(
      `SELECT approved_at IS NOT NULL AS approved FROM phone_approvals
        WHERE code = $1 AND user_id = $2 AND created_at > $3`,
      [held.code, held.user, since()],
    ),
  );
  const row = r.rows[0];
  return !row ? "gone" : row.approved ? "approved" : "waiting";
}

/** Use up the approval `token` names, when the phone approved it and it is
 *  `userId`'s: whether it signs them in. */
export async function takeApproval(token: string, userId: string): Promise<boolean> {
  const held = readToken(token);
  if (held?.user !== userId) return false;
  const r = await withClient((c) =>
    c.query(
      `DELETE FROM phone_approvals
        WHERE code = $1 AND user_id = $2 AND approved_at IS NOT NULL AND created_at > $3
       RETURNING code`,
      [held.code, userId, since()],
    ),
  );
  return r.rows.length > 0;
}
