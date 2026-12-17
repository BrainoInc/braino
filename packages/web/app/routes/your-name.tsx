import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Form, Link, redirect } from "react-router";
import { AccountError, AccountField, AccountSubmit } from "~/components/account-form";
import { getCurrentUser } from "~/lib/current-user.server";
import { MAX_NAME_LENGTH, guessName } from "~/lib/person-name";
import { changeName } from "~/lib/person-name.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/**
 * /your-name — where a person gives Braino their name, ported from Hosted
 * Braino's routes/your-name.tsx. Everyone has one, so everything that names a
 * person can, and draws their initials where there's no room for it
 * (Alexander, 2026-11-16: "Every person needs to have a name. … We need to
 * force people to give us their name so that we can use their initials in
 * here."). The root sends anyone signed in without one here once their account
 * is secure, and the field starts with a guess from their email for them to
 * correct.
 */
function signInPath(request: Request): string {
  const url = new URL(request.url);
  return `/?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`;
}

export async function loader({ request }: { request: Request }) {
  const me = await getCurrentUser(request);
  if (!me) throw redirect(signInPath(request));
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  if (me.hasName) throw redirect(next);
  return { next, suggestion: guessName(me.email || me.username) };
}

export async function action({ request }: { request: Request }) {
  const me = await getCurrentUser(request);
  if (!me) throw redirect(signInPath(request));
  const t = await requestTranslator(request);
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: t(error.message) };
    throw error;
  }
  const named = await changeName(me.id, String(form.get("name") ?? ""));
  if ("error" in named) return { error: t(named.error) };
  return redirect(safeReturnPath(String(form.get("next") ?? "")));
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Your name · Braino") }];
}

export default function YourName({
  loaderData,
  actionData,
}: {
  loaderData: Awaited<ReturnType<typeof loader>>;
  actionData?: { error?: string } | undefined;
}) {
  const t = useT();
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {"Braino"}
        </Link>{" "}
        › {t("Your name")}
      </nav>
      <Card>
        <CardHeader>
          <CardTitle>{t("What's your name?")}</CardTitle>
          <CardDescription>
            {t(
              "Braino shows it to your teammates wherever it names you, and your initials where there's no room for it.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="next" value={loaderData.next} />
            <AccountField
              label={t("Full name")}
              type="text"
              name="name"
              defaultValue={loaderData.suggestion}
              required
              maxLength={MAX_NAME_LENGTH}
              autoComplete="name"
              autoFocus
            />
            <AccountError error={actionData?.error} />
            <AccountSubmit>{t("Continue")}</AccountSubmit>
          </Form>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}
