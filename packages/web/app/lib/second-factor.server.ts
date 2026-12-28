// Two-step sign-in and the second factor (decision_01M64JTHX33N5YJG802NW7Q0YD,
// decision_01M64JV7YNX6WXPSS3QRBZBSP7), ported from Hosted Braino's
// lib/account.server.ts. A person signs in with their email and password, then
// a second factor on a page of its own: a passkey, a code from their
// authenticator app or one of its recovery codes. A device they ask Braino to
// remember skips the second step for 60 days.
//
// Two-factor sign-in is on for every open instance, with no setting to turn it
// off (decision_01M9ZGPJ63P6Z2W25G513750AW; security side
// decision_01M9ZGQHTMAHMRWWKJAF2JNMKE, structure decision_01M9ZGQJ0WNGR39J2K75YSS839).
// Unlike Hosted Braino, an instance can't count on sending email, so nothing
// here waits on an emailed link: everyone signed in without a second factor
// sets one up before any other page (decision_01M644G6E43RGT50NFWW92CM08), and
// a lost one is replaced from a recovery code, another passkey, the workspace
// owner's reset on /collaborators, or the operator (docs/operations.md).
import { withClient } from "@braino/db";
import { type Translator, msg } from "@braino/shared/i18n";
import { redirect } from "react-router";
import {
  type NewPasskey,
  checkPasskey,
  clearChallengeCookie,
  insertPasskey,
  verifyNewPasskey,
} from "./passkeys.server";
import { hashPassword, passwordError, verifyPassword } from "./password.server";
import { APPROVAL_GONE, takeApproval } from "./phone-approval.server";
import { generateRecoveryCodes, pendingRecoveryCodesCookie } from "./recovery-codes.server";
import { safeReturnPath } from "./safe-return-path";
import { clearPassCookie, createPassCookie, readPass } from "./session.server";
import {
  CODE_FAILED,
  checkSecondFactorCode,
  matchingStep,
  saveAuthenticator,
  setupSecret,
} from "./totp.server";

export interface Account {
  id: string;
  email: string;
  stamp: string;
  passwordHash: string | null;
  hasPasskey: boolean;
  hasAuthenticator: boolean;
}

/** `userId`'s account as it stands, or null when it is gone or deactivated. */
export async function accountById(userId: string): Promise<Account | null> {
  const r = await withClient((c) =>
    c.query<{
      id: string;
      email: string;
      stamp: string;
      password_hash: string | null;
      has_passkey: boolean;
      has_authenticator: boolean;
    }>(
      `SELECT id, email, stamp, password_hash,
              EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = users.id) AS has_passkey,
              EXISTS (SELECT 1 FROM authenticator_apps a WHERE a.user_id = users.id)
                AS has_authenticator
         FROM users WHERE id = $1 AND deactivated_at IS NULL`,
      [userId],
    ),
  );
  const row = r.rows[0];
  return row
    ? {
        id: row.id,
        email: row.email,
        stamp: row.stamp,
        passwordHash: row.password_hash,
        hasPasskey: row.has_passkey,
        hasAuthenticator: row.has_authenticator,
      }
    : null;
}

export function hasSecondFactor(account: Pick<Account, "hasPasskey" | "hasAuthenticator">) {
  return account.hasPasskey || account.hasAuthenticator;
}

function withNext(path: string, next: string): string {
  return next === "/" ? path : `${path}?next=${encodeURIComponent(next)}`;
}

/**
 * Sign `userId` in, remembering this device when they asked to, end the
 * sign-in step and passkey ceremony that did it, and return them to `next`.
 * When authenticator setup made recovery codes, show the one-time save step
 * first. `passwordGiven` keeps the password pass for ten minutes, so the page
 * that adds a second factor right after needn't ask for the password again.
 */
export async function signedIn(
  userId: string,
  next: string,
  {
    rememberDevice = false,
    passwordGiven = false,
    recoveryCodes = null,
    central = false,
    offerPasskey = false,
  }: {
    rememberDevice?: boolean;
    passwordGiven?: boolean;
    recoveryCodes?: string[] | null;
    /** The central accounts service vouched for this sign-in, second factor
     *  included ("Log in with Braino"). */
    central?: boolean;
    offerPasskey?: boolean;
  } = {},
): Promise<Response> {
  const account = await accountById(userId);
  if (!account) throw new Error(`No account ${userId} to sign in.`);
  const identity = {
    userId,
    stamp: account.stamp,
    ...(central ? { via: "braino" as const, offerPasskey } : {}),
  };
  const headers = new Headers();
  headers.append("Set-Cookie", createPassCookie("session", identity));
  if (rememberDevice) headers.append("Set-Cookie", createPassCookie("device", identity));
  headers.append(
    "Set-Cookie",
    passwordGiven ? createPassCookie("password", identity) : clearPassCookie("password"),
  );
  headers.append("Set-Cookie", clearChallengeCookie());
  if (recoveryCodes) {
    headers.append("Set-Cookie", pendingRecoveryCodesCookie(userId, recoveryCodes, next));
    return redirect("/recovery-codes", { headers });
  }
  return redirect(safeReturnPath(next), { headers });
}

/**
 * The step after /'s form took the right password for `account`. On a device
 * they had Braino remember, it signs them in. An account with no second factor
 * yet is signed in too, and the root sends it to /secure-account before any
 * other page; anyone else has ten minutes to confirm on /sign-in/confirm.
 */
export async function afterPassword(
  request: Request,
  account: Account,
  next: string,
): Promise<Response> {
  const device = readPass(request, "device");
  if (device?.userId === account.id && device.stamp === account.stamp) {
    return signedIn(account.id, next);
  }
  if (!hasSecondFactor(account)) return signedIn(account.id, next, { passwordGiven: true });
  return redirect(withNext("/sign-in/confirm", next), {
    headers: {
      "Set-Cookie": createPassCookie("password", { userId: account.id, stamp: account.stamp }),
    },
  });
}

/** Whose password this browser took, while that lasts and their account is
 *  as it was then; or null. */
export async function signingIn(request: Request): Promise<Account | null> {
  const pass = readPass(request, "password");
  const account = pass ? await accountById(pass.userId) : null;
  return account && account.stamp === pass?.stamp ? account : null;
}

/**
 * /sign-in/confirm, the second step: the approval their phone gave the QR code
 * this browser showed (lib/phone-approval.server.ts), a code typed, checked
 * against the person's authenticator app or recovery codes, or else the
 * passkey the browser signed with. Signs them in and, when they ticked "Remember this
 * device", lets this browser skip this step for 60 days. A browser that hasn't
 * just taken their password goes back to sign in, so only someone with the
 * password can spend the tries an authenticator app has.
 */
export async function finishSignIn(
  request: Request,
  form: FormData,
): Promise<Response | { error: string }> {
  const next = safeReturnPath(String(form.get("next") ?? ""));
  const account = await signingIn(request);
  if (!account) return redirect(withNext("/", next));
  const approval = String(form.get("approval") ?? "");
  const code = String(form.get("code") ?? "").trim();
  const used = approval
    ? (await takeApproval(approval, account.id))
      ? ({ ok: true } as const)
      : { error: APPROVAL_GONE }
    : code || !account.hasPasskey
      ? await checkSecondFactorCode(account.id, code)
      : await checkPasskey(request, form.get("response"), account.id);
  if ("error" in used) return used;
  return signedIn(account.id, next, { rememberDevice: form.get("remember") === "on" });
}

/** What /secure-account replaces or adds: the password, or a second factor, a
 *  passkey or an authenticator app (in place of any the account had). */
export type Change = "password" | "passkey" | "authenticator" | null;

const CHANGES = ["password", "passkey", "authenticator"] as const;

export function readChange(input: unknown): Change {
  return CHANGES.find((change) => change === input) ?? null;
}

/**
 * What /secure-account asks for: a new password, the one they have, or
 * nothing when this browser just gave it; and the second factor to add, or
 * null to prove it is them with one they have. Ported from Hosted Braino's
 * lib/account.server.ts: changing the password (`?change=password`) is
 * confirmed with a second factor, never the password it replaces, so it needs
 * one; an account without one sets that up first. Null when the account
 * already has a second factor and nothing was chosen, which shows what it has
 * instead.
 */
export interface Steps {
  password: "new" | "current" | "given";
  add: "passkey" | "authenticator" | null;
}

export function stepsFor(account: Account, change: Change, passwordGiven: boolean): Steps | null {
  if (change === "password" && hasSecondFactor(account)) return { password: "new", add: null };
  const add =
    change === "passkey" || change === "authenticator"
      ? change
      : hasSecondFactor(account)
        ? null
        : "passkey";
  if (!add) return null;
  return { password: passwordGiven ? "given" : "current", add };
}

/** Whether this browser gave `account`'s password in the last ten minutes,
 *  and the account is as it was then. */
export function gavePassword(request: Request, account: Account): boolean {
  const pass = readPass(request, "password");
  return pass?.userId === account.id && pass.stamp === account.stamp;
}

export const WRONG_PASSWORD = msg("That password isn't right.");
export const SIGN_IN_AGAIN = msg("Sign in again.");

/**
 * Save what /secure-account asked for. A second factor, once the password
 * proves it is them (unless this browser just gave it): a passkey the
 * browser's provider made, or the authenticator app the page offered,
 * confirmed by a code from it. Or a new password, once a second factor proves
 * it is them: a passkey, an authenticator code or a recovery code; its rule is
 * told in `t`'s language. Gives the account a new stamp, only while it is still the one
 * the session carried, which ends every other session, any pending sign-in and
 * every remembered device. Returns the recovery codes a new authenticator app
 * made, or why it can't be saved.
 */
export async function secureAccount(
  request: Request,
  account: Account,
  steps: Steps,
  form: FormData,
  t: Translator,
): Promise<{ recoveryCodes: string[] | null } | { error: string }> {
  let passwordHash: string | null = null;
  if (steps.password === "current") {
    const password = String(form.get("password") ?? "");
    if (!(await verifyPassword(password, account.passwordHash))) return { error: WRONG_PASSWORD };
  } else if (steps.password === "new") {
    const chosen = String(form.get("new_password") ?? "");
    const problem = passwordError(chosen, t);
    if (problem) return { error: problem };
    passwordHash = await hashPassword(chosen);
  }
  let passkey: NewPasskey | null = null;
  let app: { secret: Buffer; step: number } | null = null;
  let recoveryCodes: string[] | null = null;
  if (steps.add === "passkey") {
    const made = await verifyNewPasskey(request, form.get("response"));
    if ("error" in made) return made;
    if (made.userId !== account.id) return { error: SIGN_IN_AGAIN };
    passkey = made.passkey;
  } else if (steps.add === "authenticator") {
    const secret = setupSecret(account.email, account.stamp);
    const step = matchingStep(secret, String(form.get("code") ?? ""));
    if (step === null) return { error: CODE_FAILED };
    app = { secret, step };
    recoveryCodes = generateRecoveryCodes();
  } else {
    const code = String(form.get("code") ?? "").trim();
    const used =
      code || !account.hasPasskey
        ? await checkSecondFactorCode(account.id, code)
        : await checkPasskey(request, form.get("response"), account.id);
    if ("error" in used) return used;
  }
  const saved = await withClient(async (c) => {
    await c.query("BEGIN");
    try {
      const r = await c.query(
        `UPDATE users SET stamp = gen_random_uuid()::text,
                          password_hash = coalesce($3, password_hash), updated_at = now()
          WHERE id = $1 AND stamp = $2
        RETURNING id`,
        [account.id, account.stamp, passwordHash],
      );
      if (r.rows.length === 0) {
        await c.query("ROLLBACK");
        return false;
      }
      if (passkey) await insertPasskey(account.id, passkey, c);
      if (app && recoveryCodes) {
        await saveAuthenticator(account.id, app.secret, app.step, recoveryCodes, c);
      }
      await c.query("COMMIT");
      return true;
    } catch (error) {
      await c.query("ROLLBACK");
      throw error;
    }
  });
  return saved ? { recoveryCodes } : { error: SIGN_IN_AGAIN };
}
