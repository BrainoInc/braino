import { setUserPublicProfile } from "@braino/db";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader, PageMain } from "@braino/ui";
import { Form, Link, redirect } from "react-router";
import { AccountError, AccountField, AccountSubmit } from "~/components/account-form";
import { getCurrentUser } from "~/lib/current-user.server";
import { requestEmailChange } from "~/lib/email-change.server";
import { listPasskeys, removePasskey } from "~/lib/passkeys.server";
import { MAX_NAME_LENGTH, profilePath } from "~/lib/person-name";
import { changeName } from "~/lib/person-name.server";
import { changeUsername, loadProfile } from "~/lib/profile.server";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { signedIn } from "~/lib/second-factor.server";
import { authenticatorOf, removeAuthenticator } from "~/lib/totp.server";
import { canSendEmail } from "~/lib/workspace-email.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/**
 * /users/<username> — a person's profile, ported from Hosted Braino's
 * routes/users.$username.tsx. Anyone signed in opens anyone's. On their own,
 * the name in the header, a person also changes their name; their username
 * (which moves the page to /users/<new username> and leaves the old address
 * naming nobody); the address they are emailed at (a confirmation link goes to
 * the new address, and Braino switches once it is followed, /confirm-email);
 * their password (confirmed with a second factor, /secure-account); and their
 * second factors: passkeys, each named by its provider, and an authenticator
 * app. They add a passkey or set up the app, confirmed with the password, and
 * Remove either, which ends every other session and never takes their last
 * second factor (decision_01M644G5305NGN9JB7XJPRGN9H); and they make their
 * profile public.
 *
 * Hosted's profile also shows what the person did: their writes and queries
 * each day of the year, their latest writes, and a share image of that graph.
 * Those need an activity rollup open Braino doesn't have yet, so they are left
 * out, and a public profile shows its person's name and username alone.
 *
 * Signed out, any profile that isn't public, and a name nobody has, shows the
 * same way in: sign in. It never says whether the person exists ("Making
 * Braino viral", 2026-10-28).
 */
function signInPath(request: Request): string {
  return `/?next=${encodeURIComponent(new URL(request.url).pathname)}`;
}

/** "Oct 28, 2026" in the reader's language, the same on the server and in every browser. */
function dayOf(at: Date, locale: string): string {
  return new Date(at).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { username?: string };
}) {
  const t = await requestTranslator(request);
  const day = (at: Date) => dayOf(at, t.locale);
  const me = await getCurrentUser(request);
  const profile = await loadProfile(params.username ?? "");
  if (!me && !profile?.publicProfile) {
    return { landing: true as const, signIn: signInPath(request) };
  }
  if (!profile) throw new Response(t("No one in Braino has that name."), { status: 404 });
  if (params.username !== profile.person.username) {
    throw redirect(profilePath(profile.person.username));
  }
  const own = me && profile.person.id === me.id;
  return {
    landing: false as const,
    profile,
    account: own
      ? {
          email: me.email,
          canEmail: await canSendEmail(),
          passkeys: (await listPasskeys(me.id)).map((p) => ({
            id: p.id,
            provider: p.provider,
            added: day(p.created_at),
            lastUsed: p.last_used_at ? day(p.last_used_at) : null,
          })),
          authenticator: await authenticatorOf(me.id).then((app) =>
            app
              ? {
                  added: day(app.created_at),
                  lastUsed: app.last_used_at ? day(app.last_used_at) : null,
                }
              : null,
          ),
        }
      : null,
  };
}

type ActionData =
  | { nameSaved: true }
  | { nameError: string }
  | { usernameError: string }
  | { publicSaved: true }
  | { emailSent: string }
  | { emailError: string }
  | { passkeyError: string }
  | { authenticatorError: string };

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { username?: string };
}): Promise<ActionData | Response> {
  const me = await getCurrentUser(request);
  if (!me) throw redirect(signInPath(request));
  const t = await requestTranslator(request);
  if (params.username?.toLowerCase() !== me.username.toLowerCase()) {
    throw new Response(t("Only the person whose profile this is changes it."), { status: 403 });
  }
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { nameError: error.message };
    throw error;
  }
  const intent = form.get("intent");
  if (intent === "name") {
    const named = await changeName(me.id, String(form.get("name") ?? ""));
    return "error" in named ? { nameError: named.error } : { nameSaved: true };
  }
  if (intent === "username") {
    const renamed = await changeUsername(me.id, String(form.get("username") ?? ""));
    if ("error" in renamed) return { usernameError: renamed.error };
    return redirect(profilePath(renamed.username));
  }
  if (intent === "public") {
    await setUserPublicProfile(me.id, form.get("public") === "on");
    return { publicSaved: true };
  }
  if (intent === "remove-passkey" || intent === "remove-authenticator") {
    const removed =
      intent === "remove-passkey"
        ? await removePasskey(me.id, String(form.get("passkey") ?? ""))
        : await removeAuthenticator(me.id);
    if ("error" in removed) {
      return intent === "remove-passkey"
        ? { passkeyError: removed.error }
        : { authenticatorError: removed.error };
    }
    // Every session ended with it; this one starts again.
    return signedIn(me.id, profilePath(me.username));
  }
  const changed = await requestEmailChange(
    me.id,
    String(form.get("email") ?? ""),
    publicOrigin(request),
    t,
  );
  return "sent" in changed ? { emailSent: changed.sent } : { emailError: changed.error };
}

type LoaderData = Awaited<ReturnType<typeof loader>>;

export function meta({ data }: { data: LoaderData | undefined }) {
  if (!data || data.landing) return [{ title: "Braino" }];
  const { person } = data.profile;
  return [{ title: `${person.name?.trim() || person.username} · Braino` }];
}

export function headers() {
  return { "Cache-Control": "no-store" };
}

export default function Profile({
  loaderData,
  actionData,
}: {
  loaderData: LoaderData;
  actionData?: ActionData;
}) {
  const t = useT();
  if (loaderData.landing) return <Landing signIn={loaderData.signIn} />;
  const { profile, account } = loaderData;
  const { person } = profile;
  const name = person.name?.trim() || person.username;
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={
          <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Link to="/" className="hover:underline">
              {"Braino"}
            </Link>
            <span aria-hidden>›</span>
            <span>{name}</span>
          </nav>
        }
        title={name}
      >
        <p className="font-mono text-xs text-muted-foreground">@{person.username}</p>
      </PageHeader>
      {account ? (
        <div className="grid max-w-2xl grid-cols-1 gap-4">
          <AccountCards
            username={person.username}
            name={person.name}
            account={account}
            publicProfile={profile.publicProfile}
            actionData={actionData}
          />
        </div>
      ) : null}
    </PageMain>
  );
}

/** What a signed-out visitor sees of a profile that isn't public: the way in. */
function Landing({ signIn }: { signIn: string }) {
  const t = useT();
  return (
    <PageMain className="py-10">
      <Card>
        <CardHeader>
          <CardTitle>{t("This profile is for people on Braino")}</CardTitle>
          <CardDescription>{t("Sign in to see this person's profile.")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Link
            to={signIn}
            className="neu-button inline-flex rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            {t("Sign in")}
          </Link>
        </CardContent>
      </Card>
    </PageMain>
  );
}

const BUTTON_LINK =
  "neu-button bg-primary text-primary-foreground hover:opacity-90 flex w-full items-center justify-center rounded-md px-4 py-2.5 text-sm font-semibold";

/** Where a person changes their password, adds a passkey or sets up an
 *  authenticator app, returning to their own page after. */
function secureAccountPath(
  change: "password" | "passkey" | "authenticator",
  username: string,
): string {
  return `/secure-account?${new URLSearchParams({ change, next: profilePath(username) })}`;
}

type Account = NonNullable<Exclude<LoaderData, { landing: true }>["account"]>;

/** What a person changes on their own profile: their name, their username,
 *  whether it is public, their email, their password and their second factors. */
function AccountCards({
  username,
  name,
  account,
  publicProfile,
  actionData,
}: {
  username: string;
  name: string | null;
  account: Account;
  publicProfile: boolean;
  actionData?: ActionData | undefined;
}) {
  const t = useT();
  const { email, passkeys, authenticator } = account;
  const error = (text: string | null) => (text ? t(text) : null);
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t("Name")}</CardTitle>
          <CardDescription>
            {t(
              "What Braino calls you wherever it names you, such as the bylines in each workspace's Times.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="name" />
            <AccountField
              label={t("Name")}
              name="name"
              defaultValue={name ?? ""}
              required
              maxLength={MAX_NAME_LENGTH}
              autoComplete="name"
              placeholder={t("Your full name")}
            />
            <AccountError
              error={error(actionData && "nameError" in actionData ? actionData.nameError : null)}
            />
            {actionData && "nameSaved" in actionData ? (
              <output className="block text-xs text-muted-foreground">{t("Saved.")}</output>
            ) : null}
            <AccountSubmit>{t("Save name")}</AccountSubmit>
          </Form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Username")}</CardTitle>
          <CardDescription>
            {t(
              "Shown as @{username} beside your name and in your profile's address, /users/{username}. Links that use your old username stop working when you change it.",
              { username },
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="username" />
            <AccountField
              label={t("Username")}
              name="username"
              defaultValue={username}
              required
              maxLength={39}
              autoComplete="nickname"
              autoCapitalize="none"
              spellCheck={false}
            />
            <AccountError
              error={error(
                actionData && "usernameError" in actionData ? actionData.usernameError : null,
              )}
            />
            <AccountSubmit>{t("Save username")}</AccountSubmit>
          </Form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Public profile")}</CardTitle>
          <CardDescription>
            {t(
              "A public profile shows your name and username to anyone, signed in or not. Nothing from your workspace shows.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="public" />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="public" defaultChecked={publicProfile} />
              {t("Make your profile public")}
            </label>
            {actionData && "publicSaved" in actionData ? (
              <output className="block text-xs text-muted-foreground">{t("Saved.")}</output>
            ) : null}
            <AccountSubmit>{t("Save")}</AccountSubmit>
          </Form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Email")}</CardTitle>
          <CardDescription>
            {t.rich(
              "You sign in with <email>{address}</email>, and Braino sends your email there.",
              { address: email, email: (children) => <strong>{children}</strong> },
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {actionData && "emailSent" in actionData ? (
            <output className="block text-xs text-muted-foreground">
              {t.rich(
                "Braino sent a link to <email>{address}</email>. Follow it to switch to that address.",
                { address: actionData.emailSent, email: (children) => <strong>{children}</strong> },
              )}
            </output>
          ) : account.canEmail ? (
            <Form method="post" className="space-y-3">
              <input type="hidden" name="intent" value="email" />
              <AccountField
                label={t("New email")}
                type="email"
                name="email"
                required
                autoComplete="email"
              />
              <AccountError
                error={error(
                  actionData && "emailError" in actionData ? actionData.emailError : null,
                )}
              />
              <AccountSubmit>{t("Change email")}</AccountSubmit>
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
          <CardDescription>
            {t(
              "You sign in with your email, your password and a passkey or a code from your authenticator app. Changing your password signs you out everywhere else.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link to={secureAccountPath("password", username)} className={BUTTON_LINK}>
            {t("Change password")}
          </Link>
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
          <AccountError
            error={error(
              actionData && "passkeyError" in actionData ? actionData.passkeyError : null,
            )}
          />
          <Link to={secureAccountPath("passkey", username)} className={BUTTON_LINK}>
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
              <p className="text-xs text-muted-foreground">
                {authenticator.lastUsed
                  ? t("Set up {added} · Last used {lastUsed}", {
                      added: authenticator.added,
                      lastUsed: authenticator.lastUsed,
                    })
                  : t("Set up {added}", { added: authenticator.added })}
              </p>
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
          <AccountError
            error={error(
              actionData && "authenticatorError" in actionData
                ? actionData.authenticatorError
                : null,
            )}
          />
          <Link to={secureAccountPath("authenticator", username)} className={BUTTON_LINK}>
            {authenticator
              ? t("Replace authenticator app and recovery codes")
              : t("Set up an authenticator app")}
          </Link>
        </CardContent>
      </Card>
    </>
  );
}
