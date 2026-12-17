import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Link } from "react-router";
import { AccountError, AccountForm } from "~/components/account-form";
import { approveSignIn, pendingApproval } from "~/lib/phone-approval.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/**
 * /sign-in/approve?code=… — the page the QR code on /sign-in/confirm opens on
 * the person's phone (lib/phone-approval.server.ts), ported from Hosted
 * Braino's routes/sign-in.approve.tsx: it names the account and the browser
 * the sign-in comes from, and approves it with the phone's passkey for that
 * account. Approving signs the phone in to nothing; the computer that showed
 * the code finishes signing in by itself.
 */
export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") ?? "";
  return {
    code,
    pending: await pendingApproval(code, await requestTranslator(request)),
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
  return approveSignIn(request, String(form.get("sign_in") ?? ""), form.get("response"));
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Approve signing in · Braino") }];
}

export function headers() {
  return { "Cache-Control": "no-store" };
}

export default function ApproveSignIn({
  loaderData,
  actionData,
}: {
  loaderData: Awaited<ReturnType<typeof loader>>;
  actionData?: { approved?: boolean; error?: string } | undefined;
}) {
  const t = useT();
  const { code, pending } = loaderData;
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {t("Sign in")}
        </Link>{" "}
        › {t("Approve")}
      </nav>
      <Card>
        {actionData?.approved ? (
          <CardHeader>
            <CardTitle>{t("Approved")}</CardTitle>
            <CardDescription>
              {t("Go back to the other computer. It finishes signing you in by itself.")}
            </CardDescription>
          </CardHeader>
        ) : pending ? (
          <>
            <CardHeader>
              <CardTitle>{t("Approve this sign-in?")}</CardTitle>
              <CardDescription>
                {t(
                  "{browser} is signing in to Braino as {email}. Approve only if that's you, on a computer you're using right now.",
                  { browser: pending.browser, email: pending.email },
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AccountForm passkey="use" approval={code} submitLabel={t("Approve with passkey")}>
                {/* Not `code`, which AccountForm takes for a typed code
                    standing in for the passkey. */}
                <input type="hidden" name="sign_in" value={code} />
              </AccountForm>
              <AccountError error={actionData?.error && t(actionData.error)} />
              <p className="mt-3 text-xs text-muted-foreground">
                {t.rich(
                  "Not you? Don't approve it. Someone has your password, so <change>change it</change>.",
                  {
                    change: (children) => (
                      <Link to="/forgot-password" className="text-primary hover:underline">
                        {children}
                      </Link>
                    ),
                  },
                )}
              </p>
            </CardContent>
          </>
        ) : (
          <CardHeader>
            <CardTitle>{t("This code has expired")}</CardTitle>
            <CardDescription>
              {t("Show a new one on the computer you're signing in on, and scan it again.")}
            </CardDescription>
          </CardHeader>
        )}
      </Card>
    </NarrowPageMain>
  );
}
