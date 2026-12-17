import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Form, Link, redirect } from "react-router";
import { AccountError, AccountField, AccountForm } from "~/components/account-form";
import { requestEmailChange } from "~/lib/email-change.server";
import { listPasskeys, removePasskey } from "~/lib/passkeys.server";
import { publicOrigin } from "~/lib/public-origin.server";
import { unusedRecoveryCodes } from "~/lib/recovery-codes.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";
import {
  type Account,
  type Change,
  SIGN_IN_AGAIN,
  type Steps,
  accountById,
  gavePassword,
  hasSecondFactor,
  readChange,
  secureAccount,
  signedIn,
  stepsFor,
} from "~/lib/second-factor.server";
import { readSessionIdentity } from "~/lib/session.server";
import { authenticatorOf, authenticatorSetup, removeAuthenticator } from "~/lib/totp.server";
import { canSendEmail } from "~/lib/workspace-email.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/**
 * /secure-account — where a person sets up the second factor they sign in with
 * after their email and password (decision_01M644H6QSMTTBBFT0JAR8TEDM), ported
 * from Hosted Braino: a passkey, or an authenticator app, set up by scanning
 * the QR code the page shows and typing a code it makes; setup then shows the
 * app's one-use recovery codes. Everyone signed in without one is sent here
 * before any other page (decision_01M644G6E43RGT50NFWW92CM08), `?next=` being
 * where they were going.
 *
 * With a second factor, the page lists the passkeys and the authenticator app
 * the account has, to add another passkey (`?change=passkey`), set up or
 * replace the app (`?change=authenticator`), or remove either, never the last.
 * Adding asks for the password, unless this browser gave it in the last ten
 * minutes. Changing the password (`?change=password`, from Hosted Braino's
 * page) is confirmed with a second factor instead: a passkey, an authenticator
 * code or a recovery code. Changing the email sends a link to the new address,
 * which /confirm-email follows (decision_01M5EA9HVPXG0SF7FVZWCGXSQ1), once the
 * workspace has an email plugin to send it with. Every save and removal gives the account a new stamp, which ends
 * every other session and forgets every remembered device, and signs this
 * browser in again (decision_01M64JV7YNX6WXPSS3QRBZBSP7).
 */
async function signedInAccount(request: Request): Promise<Account> {
  const session = readSessionIdentity(request);
  const account = session ? await accountById(session.userId) : null;
  if (!account || account.stamp !== session?.stamp) {
    const url = new URL(request.url);
    throw redirect(`/?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
  }
  return account;
}

function day(at: Date): string {
  return new Date(at).toISOString().slice(0, 10);
}

export async function loader({ request }: { request: Request }) {
  const account = await signedInAccount(request);
  const url = new URL(request.url);
  const next = safeReturnPath(url.searchParams.get("next"));
  // Changing the password is confirmed with a second factor, so an account
  // without one sets that up first.
  const asked = readChange(url.searchParams.get("change"));
  const change: Change = asked === "password" && !hasSecondFactor(account) ? null : asked;
  const steps = stepsFor(account, change, gavePassword(request, account));
  const app = await authenticatorOf(account.id);
  return {
    next,
    email: account.email,
    change,
    steps,
    hasPasskey: account.hasPasskey,
    hasAuthenticator: account.hasAuthenticator,
    canEmail: steps ? false : await canSendEmail(),
    backup: steps?.add === "authenticator" && account.hasPasskey && !account.hasAuthenticator,
    setup: steps?.add === "authenticator" ? authenticatorSetup(account.email, account.stamp) : null,
    passkeys: (await listPasskeys(account.id)).map((passkey) => ({
      id: passkey.id,
      provider: passkey.provider,
      added: day(passkey.created_at),
      lastUsed: passkey.last_used_at ? day(passkey.last_used_at) : null,
    })),
    authenticator: app
      ? {
          added: day(app.created_at),
          lastUsed: app.last_used_at ? day(app.last_used_at) : null,
          recoveryCodes: await unusedRecoveryCodes(account.id),
        }
      : null,
  };
}

export async function action({ request }: { request: Request }) {
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: error.message };
    throw error;
  }
  const account = await signedInAccount(request);
  const next = safeReturnPath(String(form.get("next") ?? ""));
  const intent = String(form.get("intent") ?? "");
  if (intent === "email") {
    const t = await requestTranslator(request);
    const sent = await requestEmailChange(
      account.id,
      String(form.get("email") ?? ""),
      publicOrigin(request),
      t,
    );
    return "error" in sent ? { error: sent.error } : { emailSent: sent.sent };
  }
  if (intent === "remove-passkey" || intent === "remove-authenticator") {
    const removed =
      intent === "remove-passkey"
        ? await removePasskey(account.id, String(form.get("passkey") ?? ""))
        : await removeAuthenticator(account.id);
    if ("error" in removed) return { error: removed.error };
    return signedIn(account.id, "/secure-account");
  }
  const steps = stepsFor(account, readChange(form.get("change")), gavePassword(request, account));
  if (!steps) return { error: SIGN_IN_AGAIN };
  const saved = await secureAccount(
    request,
    account,
    steps,
    form,
    await requestTranslator(request),
  );
  if ("error" in saved) return saved;
  // After a passkey, an authenticator app as a backup for computers without
  // it, which may wait; it doesn't ask again for the password.
  const offer = steps.add === "passkey" && !account.hasAuthenticator;
  return signedIn(account.id, offer ? backupPath(next) : next, {
    passwordGiven: offer,
    recoveryCodes: saved.recoveryCodes,
  });
}

function backupPath(next: string): string {
  return `/secure-account?${new URLSearchParams({ change: "authenticator", next })}`;
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Secure your account · Braino") }];
}

export function headers() {
  return { "Cache-Control": "no-store" };
}

type Page = Awaited<ReturnType<typeof loader>>;

const LINK = "text-primary hover:underline";
const BUTTON_LINK = "neu-button inline-flex rounded-md px-3 py-1.5 text-xs font-semibold";

function changePath(page: Page, change: Exclude<Change, null>): string {
  const query = new URLSearchParams({ change });
  if (page.next !== "/") query.set("next", page.next);
  return `/secure-account?${query}`;
}

export default function SecureAccount({
  loaderData,
  actionData,
}: {
  loaderData: Page;
  actionData?: { error?: string; emailSent?: string } | undefined;
}) {
  const t = useT();
  const error = actionData?.error && t(actionData.error);
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {"Braino"}
        </Link>{" "}
        › {t("Secure your account")}
      </nav>
      {loaderData.steps ? (
        <Card>
          <StepsForm page={loaderData} steps={loaderData.steps} error={error} />
        </Card>
      ) : (
        <Factors page={loaderData} error={error} emailSent={actionData?.emailSent} />
      )}
    </NarrowPageMain>
  );
}

/** The form that adds a second factor: the password unless just given, then
 *  a passkey, or the authenticator app's QR code and a code from it. */
function StepsForm({ page, steps, error }: { page: Page; steps: Steps; error?: string | "" }) {
  const t = useT();
  const added = steps.add;
  const firstFactor = page.passkeys.length === 0 && !page.authenticator;
  const factors = confirmWith(page);
  const passkey = added === "passkey" ? "add" : !added && page.hasPasskey ? "use" : null;
  return (
    <>
      <CardHeader>
        <CardTitle>
          {added === "passkey"
            ? t("Add a passkey")
            : added === "authenticator"
              ? t("Set up an authenticator app")
              : t("Choose a new password")}
        </CardTitle>
        <CardDescription>
          {!added
            ? t(
                "Then confirm with {factors, select, all {your passkey, authenticator app or a recovery code} authenticator {your authenticator app or a recovery code} other {your passkey}}. You'll be signed out everywhere else.",
                { factors },
              )
            : page.backup
              ? t("A code from it signs you in on computers that don't have your passkey.")
              : firstFactor
                ? t(
                    "Braino signs you in with your email, your password and a passkey or a code from an authenticator app. Set one up to keep going.",
                  )
                : steps.password === "current"
                  ? t(
                      "Confirm with your password, then set up {added, select, authenticator {an authenticator app} other {a passkey}}. You'll be signed out everywhere else.",
                      { added },
                    )
                  : t("You'll be signed out everywhere else.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <AccountForm
          passkey={passkey}
          submitLabel={
            added === "passkey"
              ? t("Add passkey")
              : added === "authenticator"
                ? t("Set up authenticator app")
                : t("Save password")
          }
        >
          <input type="hidden" name="next" value={page.next} />
          {page.change ? <input type="hidden" name="change" value={page.change} /> : null}
          {/* For a password manager to save the password under. */}
          <input
            type="text"
            name="email"
            defaultValue={page.email}
            autoComplete="username"
            hidden
          />
          {steps.password === "new" ? (
            <AccountField
              label={t("New password")}
              type="password"
              name="new_password"
              required
              minLength={12}
              maxLength={200}
              autoComplete="new-password"
            />
          ) : steps.password === "current" ? (
            <AccountField
              label={t("Your password")}
              type="password"
              name="password"
              required
              autoComplete="current-password"
            />
          ) : null}
          {added === "passkey" ? (
            <p className="text-xs">
              <Link to={changePath(page, "authenticator")} className={LINK}>
                {t("Use an authenticator app instead")}
              </Link>
            </p>
          ) : null}
          {page.setup ? (
            <>
              <p className="text-xs text-muted-foreground">
                {page.backup
                  ? t(
                      "Scan this code with your authenticator app: Google Authenticator, Microsoft Authenticator, 1Password, Authy or another.",
                    )
                  : t.rich(
                      "Scan this code with your authenticator app: Google Authenticator, Microsoft Authenticator, 1Password, Authy or another. <passkey>Use a passkey instead</passkey>",
                      {
                        passkey: (children) => (
                          <Link to={changePath(page, "passkey")} className={LINK}>
                            {children}
                          </Link>
                        ),
                      },
                    )}
              </p>
              <img
                src={page.setup.qr}
                alt={t("QR code for your authenticator app")}
                className="mx-auto h-48 w-48 rounded-md"
              />
              <p className="text-xs text-muted-foreground">
                {t.rich("Can't scan it? Type this key in the app: <code>{key}</code>", {
                  key: page.setup.key,
                  code: (children) => (
                    <code className="break-all font-mono text-foreground">{children}</code>
                  ),
                })}
              </p>
              <AccountField
                label={t("Code from your authenticator app")}
                name="code"
                required
                inputMode="numeric"
                pattern="[0-9 ]*"
                maxLength={7}
                autoComplete="one-time-code"
                spellCheck={false}
              />
            </>
          ) : null}
          {!added && page.hasAuthenticator ? (
            <AccountField
              label={t("Authenticator or recovery code")}
              name="code"
              required={!page.hasPasskey}
              maxLength={19}
              autoComplete="one-time-code"
              spellCheck={false}
            />
          ) : null}
          {!added && page.hasAuthenticator && page.hasPasskey ? (
            <p className="text-xs text-muted-foreground">
              {t("Using a passkey? Leave the code empty.")}
            </p>
          ) : null}
        </AccountForm>
        <AccountError error={error} />
        {page.backup || !firstFactor ? (
          <p className="mt-3 text-xs">
            <Link to={page.backup ? page.next : "/secure-account"} className={LINK}>
              {t("Not now")}
            </Link>
          </p>
        ) : null}
      </CardContent>
    </>
  );
}

/** Which second factors the person can prove it is them with: the `factors`
 *  choice in the sentences that say "confirm with …". */
function confirmWith(page: Page): "all" | "authenticator" | "passkey" {
  if (page.hasPasskey && page.hasAuthenticator) return "all";
  return page.hasAuthenticator ? "authenticator" : "passkey";
}

/** The second factors the account has, to add, replace or remove. */
function Factors({
  page,
  error,
  emailSent,
}: { page: Page; error?: string | ""; emailSent?: string | undefined }) {
  const t = useT();
  const { passkeys, authenticator } = page;
  return (
    <>
      <Card id="email">
        <CardHeader>
          <CardTitle>{t("Email")}</CardTitle>
          <CardDescription>
            {t.rich(
              "You sign in with <email>{address}</email>, and Braino sends your email there.",
              {
                address: page.email,
                email: (children) => <span className="text-foreground">{children}</span>,
              },
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {emailSent ? (
            <output className="block text-xs">
              {t(
                "Check {email} for a link to confirm it. Until you follow it, Braino keeps using your current address.",
                { email: emailSent },
              )}
            </output>
          ) : page.canEmail ? (
            <Form method="post" className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="intent" value="email" />
              <div className="min-w-0 flex-1">
                <AccountField
                  label={t("New email")}
                  type="email"
                  name="email"
                  required
                  autoComplete="email"
                />
              </div>
              <button type="submit" className={BUTTON_LINK}>
                {t("Send confirmation link")}
              </button>
            </Form>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t(
                "To change it, the workspace needs an email provider to send the confirmation link with.",
              )}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Password")}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          <Link to={changePath(page, "password")} className={LINK}>
            {t("Change your password")}
          </Link>{" "}
          <span className="text-muted-foreground">
            {t(
              "(confirm with {factors, select, all {your passkey, authenticator app or a recovery code} authenticator {your authenticator app or a recovery code} other {your passkey}})",
              { factors: confirmWith(page) },
            )}
          </span>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Passkeys")}</CardTitle>
          <CardDescription>
            {t(
              "You can sign in with any of these. Adding or removing one signs you out everywhere else.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {passkeys.length > 0 ? (
            <ul className="space-y-2">
              {passkeys.map((passkey) => (
                <li key={passkey.id} className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{passkey.provider}</p>
                    <p className="text-xs text-muted-foreground">
                      {passkey.lastUsed
                        ? t("Added {added} · Last used {lastUsed}", {
                            added: passkey.added,
                            lastUsed: passkey.lastUsed,
                          })
                        : t("Added {added}", { added: passkey.added })}
                    </p>
                  </div>
                  {passkeys.length > 1 || authenticator ? (
                    <Form method="post">
                      <input type="hidden" name="intent" value="remove-passkey" />
                      <input type="hidden" name="passkey" value={passkey.id} />
                      <button type="submit" className="text-xs text-destructive hover:underline">
                        {t("Remove")}
                      </button>
                    </Form>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t("You have no passkey yet.")}</p>
          )}
          <Link to={changePath(page, "passkey")} className={BUTTON_LINK}>
            {t("Add a passkey")}
          </Link>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Authenticator app")}</CardTitle>
          <CardDescription>
            {t(
              "An app such as Google Authenticator, 1Password or Authy shows a new code every 30 seconds, which you can sign in with instead of a passkey. Setting it up also gives you one-use recovery codes for when you lose the app.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {authenticator ? (
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs text-muted-foreground">
                <p>
                  {authenticator.lastUsed
                    ? t("Set up {added} · Last used {lastUsed}", {
                        added: authenticator.added,
                        lastUsed: authenticator.lastUsed,
                      })
                    : t("Set up {added}", { added: authenticator.added })}
                </p>
                <p>
                  {t("{count, plural, one {# recovery code left} other {# recovery codes left}}", {
                    count: authenticator.recoveryCodes,
                  })}
                </p>
              </div>
              {passkeys.length > 0 ? (
                <Form method="post">
                  <input type="hidden" name="intent" value="remove-authenticator" />
                  <button type="submit" className="text-xs text-destructive hover:underline">
                    {t("Remove")}
                  </button>
                </Form>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("You have no authenticator app yet.")}
            </p>
          )}
          <Link to={changePath(page, "authenticator")} className={BUTTON_LINK}>
            {authenticator
              ? t("Replace authenticator app and recovery codes")
              : t("Set up an authenticator app")}
          </Link>
        </CardContent>
      </Card>
      <AccountError error={error} />
    </>
  );
}
