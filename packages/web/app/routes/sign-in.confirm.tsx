import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { useEffect, useRef, useState } from "react";
import { Link, redirect, useSubmit } from "react-router";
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
 * authenticator app or one of its recovery codes, or, on a computer without the
 * passkey, approves from their phone with the passkey on it, and may have
 * Braino remember this device for 60 days, so their password alone signs them in on it. Only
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
  const [remember, setRemember] = useState(false);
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
              <input
                type="checkbox"
                name="remember"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
                className="h-4 w-4 shrink-0 accent-primary"
              />
              {t("Remember this device for 60 days")}
            </label>
          </AccountForm>
          <AccountError error={actionData?.error && t(actionData.error)} />
          {hasPasskey ? <ApproveFromPhone next={next} remember={remember} /> : null}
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

/**
 * "Approve from your phone", for a computer without the passkey and without
 * the Bluetooth the browser's own phone option needs (Alexander, 2026-11-06),
 * ported from Hosted Braino: a QR code the phone's camera opens at
 * /sign-in/approve, where the phone's passkey approves; meanwhile the page asks
 * /sign-in/phone every two seconds, and once the phone has approved, finishes
 * signing in with the approval.
 */
function ApproveFromPhone({ next, remember }: { next: string; remember: boolean }) {
  const t = useT();
  const submit = useSubmit();
  const [shown, setShown] = useState<{ qr: string; token: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The box may be ticked while the phone approves.
  const remembered = useRef(remember);
  remembered.current = remember;

  async function show() {
    setProblem(null);
    const answer = await fetch("/sign-in/phone", { method: "POST" }).catch(() => null);
    const body = (await answer?.json().catch(() => null)) as {
      qr?: string;
      token?: string;
      error?: string;
    } | null;
    if (!answer?.ok || !body?.qr || !body.token) {
      setProblem(body?.error ?? msg("Braino couldn't show a code. Try again."));
      return;
    }
    setShown({ qr: body.qr, token: body.token });
  }

  useEffect(() => {
    if (!shown) return;
    let done = false;
    const timer = setInterval(async () => {
      const answer = await fetch(`/sign-in/phone?token=${encodeURIComponent(shown.token)}`).catch(
        () => null,
      );
      const { status, error } = answer?.ok
        ? ((await answer.json()) as { status: string; error?: string })
        : { status: "waiting" };
      if (done || status === "waiting") return;
      done = true;
      clearInterval(timer);
      if (status === "approved") {
        submit(
          {
            approval: shown.token,
            next,
            ...(remembered.current ? { remember: "on" } : {}),
          },
          { method: "post" },
        );
      } else {
        setShown(null);
        setProblem(error ?? null);
      }
    }, 2000);
    return () => {
      done = true;
      clearInterval(timer);
    };
  }, [shown, next, submit]);

  return (
    <div className="mt-4 space-y-3 border-t border-border pt-4 text-xs">
      {shown ? (
        <>
          <img
            src={shown.qr}
            alt={t("QR code to approve this sign-in from your phone")}
            className="mx-auto h-48 w-48 rounded-md"
          />
          <p className="text-muted-foreground">
            {t(
              "Scan this with your phone's camera, then approve with the passkey on your phone. This page signs you in as soon as you do.",
            )}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">
          {t.rich("Not at your usual computer? <approve>Approve from your phone</approve>", {
            approve: (children) => (
              <button type="button" onClick={show} className="text-primary hover:underline">
                {children}
              </button>
            ),
          })}
        </p>
      )}
      <AccountError error={problem && t(problem)} />
    </div>
  );
}
