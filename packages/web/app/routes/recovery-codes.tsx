import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { useState } from "react";
import { Form, Link, redirect } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import {
  clearPendingRecoveryCodesCookie,
  readPendingRecoveryCodes,
} from "~/lib/recovery-codes.server";
import { metaTranslator } from "~/locales/catalog";

/**
 * /recovery-codes — the one-time step immediately after an authenticator app
 * is set up. Plaintext codes arrive only in a short-lived sealed cookie; the
 * database has their hashes. Confirming clears the cookie and continues where
 * account setup was headed. Ported from Hosted Braino.
 */
export async function loader({ request }: { request: Request }) {
  const me = await getCurrentUser(request);
  const pending = readPendingRecoveryCodes(request);
  if (!me || !pending || pending.userId !== me.id) {
    throw redirect(me ? "/secure-account" : "/?next=%2Frecovery-codes");
  }
  return { codes: pending.codes, next: pending.next };
}

export async function action({ request }: { request: Request }) {
  const me = await getCurrentUser(request);
  const pending = readPendingRecoveryCodes(request);
  const headers = { "Set-Cookie": clearPendingRecoveryCodesCookie() };
  if (!me || !pending || pending.userId !== me.id) {
    throw redirect(me ? "/secure-account" : "/", { headers });
  }
  return redirect(pending.next, { headers });
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Save your recovery codes · Braino") }];
}

export function headers() {
  return { "Cache-Control": "no-store" };
}

export default function RecoveryCodes({
  loaderData,
}: {
  loaderData: Awaited<ReturnType<typeof loader>>;
}) {
  const t = useT();
  const { codes } = loaderData;
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {"Braino"}
        </Link>{" "}
        › {t("Recovery codes")}
      </nav>
      <Card>
        <CardHeader>
          <CardTitle>{t("Save your recovery codes")}</CardTitle>
          <CardDescription>
            {t(
              "If you lose your authenticator app, use one of these codes to sign in. Each code works once. You won't see them again.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ol className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-md bg-background p-4 font-mono text-sm sm:grid-cols-2">
            {codes.map((code) => (
              <li key={code} className="select-all">
                {code}
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={copyAll}
            className="neu-button w-full rounded-md px-4 py-2 text-sm font-semibold"
          >
            {copyState === "copied"
              ? t("Copied")
              : copyState === "failed"
                ? t("Copy failed — select the codes")
                : t("Copy all codes")}
          </button>
          <p className="text-xs text-muted-foreground">
            {t(
              "Keep them somewhere separate from your authenticator app, such as your password manager.",
            )}
          </p>
          <Form method="post">
            <button
              type="submit"
              className="neu-button w-full rounded-md bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
            >
              {t("Codes saved")}
            </button>
          </Form>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}
