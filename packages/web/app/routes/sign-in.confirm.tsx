import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Link, redirect } from "react-router";
import { AccountError, AccountField, AccountForm } from "~/components/account-form";
import { getCurrentUser } from "~/lib/current-user.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";
import { finishSignIn, signingIn } from "~/lib/second-factor.server";
import { metaTranslator } from "~/locales/catalog";

/**
 * /sign-in/confirm — the second step of signing in
 * (decision_01M64JTHX33N5YJG802NW7Q0YD), ported from Hosted Braino: once / took
 * their password, the person confirms with their passkey, a code from their
 * authenticator app or one of its recovery codes, and may have Braino remember
 * this device for 60 days, so their password alone signs them in on it. Only
 * the browser that just took their password gets here; any other goes back.
 */
export async function loader({ request }: { request: Request }) {
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  if (await getCurrentUser(request)) throw redirect(next);
  const account = await signingIn(request);
  if (!account) throw redirect(next === "/" ? "/" : `/?next=${encodeURIComponent(next)}`);
  return {
    next,
    email: account.email,
    hasPasskey: account.hasPasskey,
    hasAuthenticator: account.hasAuthenticator,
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
  return finishSignIn(request, form);
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Confirm it's you · Braino") }];
}

export default function ConfirmSignIn({
  loaderData,
  actionData,
}: {
  loaderData: Awaited<ReturnType<typeof loader>>;
  actionData?: { error?: string } | undefined;
}) {
  const t = useT();
  const { next, email, hasPasskey, hasAuthenticator } = loaderData;
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {t("Sign in")}
        </Link>{" "}
        › {t("Confirm")}
      </nav>
      <Card>
        <CardHeader>
          <CardTitle>{t("Confirm it's you")}</CardTitle>
          <CardDescription>
            {hasPasskey && hasAuthenticator
              ? t(
                  "Use your passkey, or type an authenticator or recovery code, to finish signing in as {email}.",
                  { email },
                )
              : hasPasskey
                ? t("Use your passkey to finish signing in as {email}.", { email })
                : t("Type an authenticator or recovery code to finish signing in as {email}.", {
                    email,
                  })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AccountForm
            passkey={hasPasskey ? "use" : null}
            submitLabel={hasAuthenticator ? t("Confirm") : t("Use passkey")}
          >
            <input type="hidden" name="next" value={next} />
            {hasAuthenticator ? (
              <AccountField
                label={t("Authenticator or recovery code")}
                name="code"
                maxLength={19}
                autoComplete="one-time-code"
                autoFocus
                required={!hasPasskey}
                spellCheck={false}
              />
            ) : null}
            {hasPasskey && hasAuthenticator ? (
              <p className="text-xs text-muted-foreground">
                {t("Leave the code empty to use your passkey.")}
              </p>
            ) : null}
            <label className="flex w-fit cursor-pointer items-center gap-2.5 text-xs">
              <input type="checkbox" name="remember" className="h-4 w-4 shrink-0 accent-primary" />
              {t("Remember this device for 60 days")}
            </label>
          </AccountForm>
          <AccountError error={actionData?.error && t(actionData.error)} />
          <p className="mt-3 text-xs text-muted-foreground">
            {t(
              "Lost your passkey and authenticator app? Ask your workspace owner to reset your second factor.",
            )}
          </p>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}
