import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Form, Link, redirect } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import { EXPIRED_LINK, confirmEmailChange, readEmailChangeLink } from "~/lib/email-change.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { metaTranslator } from "~/locales/catalog";

const ANOTHER_ACCOUNT = msg(
  "This link was sent for another account. Sign in as that account to use it.",
);

type Outcome = { error: string } | { to: string; token: string } | { email: string };

/**
 * /confirm-email?token=… — the link Braino emailed a new address: confirming it
 * moves the account to that address, which it signs in with and is emailed at
 * from now on (decision_01M5EA9HVPXG0SF7FVZWCGXSQ1). Ported from Hosted
 * Braino's routes/confirm-email.tsx. It works only while the account still has
 * the address it replaces.
 *
 * Opening the link changes nothing, and only the account that asked for the
 * change confirms it, signed in. Anyone can ask to move their account onto an
 * address they don't hold: when the link alone did the move, the address's
 * owner opening it handed the asker an account in their name (2026-10-28
 * security review).
 */
function linkFor(token: string, me: { id: string } | null): Outcome | null {
  const link = readEmailChangeLink(token);
  if (!link) return { error: EXPIRED_LINK };
  if (!me) return null;
  if (me.id !== link.userId) return { error: ANOTHER_ACCOUNT };
  return { to: link.to, token };
}

export async function loader({ request }: { request: Request }): Promise<Outcome> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const outcome = linkFor(token, await getCurrentUser(request));
  if (outcome) return outcome;
  throw redirect(`/?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
}

export async function action({ request }: { request: Request }): Promise<Outcome> {
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: error.message };
    throw error;
  }
  const token = String(form.get("token") ?? "");
  const outcome = linkFor(token, await getCurrentUser(request));
  if (!outcome) return { error: ANOTHER_ACCOUNT };
  if ("error" in outcome) return outcome;
  const confirmed = await confirmEmailChange(token);
  return "error" in confirmed ? { error: confirmed.error } : { email: confirmed.email };
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Confirm your email · Braino") }];
}

export function headers() {
  return { "Cache-Control": "no-store" };
}

export default function ConfirmEmail({
  loaderData,
  actionData,
}: {
  loaderData: Outcome;
  actionData?: Outcome;
}) {
  const t = useT();
  const shown = actionData ?? loaderData;
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {"Braino"}
        </Link>{" "}
        › {t("Confirm your email")}
      </nav>
      <Card>
        {"error" in shown ? (
          <CardHeader>
            <CardTitle>{t("This link doesn't work anymore")}</CardTitle>
            <CardDescription>{t(shown.error)}</CardDescription>
          </CardHeader>
        ) : "email" in shown ? (
          <CardHeader>
            <CardTitle>{t("Your email is now {email}", { email: shown.email })}</CardTitle>
            <CardDescription>
              {t("Sign in with it from now on; Braino sends its email there.")}{" "}
              <Link to="/" className="text-primary hover:underline">
                {t("Continue")}
              </Link>
            </CardDescription>
          </CardHeader>
        ) : (
          <>
            <CardHeader>
              <CardTitle>{t("Use {email} as your email?", { email: shown.to })}</CardTitle>
              <CardDescription>
                {t(
                  "Your account signs in with it and gets Braino's email there from now on. Continue only if you asked for this change.",
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Form method="post">
                <input type="hidden" name="token" value={shown.token} />
                <button
                  type="submit"
                  className="neu-button inline-flex rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                >
                  {t("Use this address")}
                </button>
              </Form>
            </CardContent>
          </>
        )}
      </Card>
    </NarrowPageMain>
  );
}
