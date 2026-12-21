import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import {
  AppConnections,
  Card,
  CollectionChoices,
  CommunicationChoices,
  InviteAddresses,
  SetupStep,
  UseAnswer,
  WorkspaceAudience,
} from "@braino/ui";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import {
  Form,
  Link,
  data,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { RoleSelect, WriteTypeSelect } from "~/components/invitation-fields";
import { connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { sendInvitation } from "~/lib/invitation.server";
import {
  advance,
  afterApps,
  afterAudience,
  choices,
  communicationChoices,
  communicationPicked,
  setupOwner,
  suggestions,
} from "~/lib/onboarding.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { canSendEmail } from "~/lib/workspace-email.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Set up") }];
}

export async function loader({ request }: { request: Request }) {
  const owner = await setupOwner(request);
  const p = owner.progress;
  if (p.step === "apps")
    return {
      step: p.step,
      personal: p.personal,
      apps: await loadCollectionApps(owner.workspace.id),
    };
  if (p.step === "invite")
    return { ...p, canEmail: await canSendEmail(), managed: providersManaged() };
  if (p.step === "communication") return { ...p, ...(await communicationChoices(owner)) };
  if (p.step !== "collections") return p;
  const catalog = await choices(owner);
  return {
    ...p,
    ...catalog,
    selected: p.selected.filter((id) => catalog.collections.some((c) => c.id === id)),
  };
}

export async function action({ request }: { request: Request }) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid request origin", { status: 403 });
  const t = await requestTranslator(request);
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError)
      return data({ error: t(error.message) }, { status: error.status });
    throw error;
  }
  const intent = form.get("intent");
  const owner = await setupOwner(request, intent === "start");
  if (intent === "start") return redirect("/onboarding");
  const p = owner.progress;
  if (intent === "connect" && p.step === "apps")
    return connectApp(
      { workspaceId: owner.workspace.id, userId: owner.user.id },
      form,
      "/onboarding",
    );
  if (intent === "skip") return advance(owner, null);
  if (intent === "change" && p.step === "collections")
    return advance(owner, {
      step: "uses",
      personal: p.personal,
      answer: p.answer,
      ...(p.communication ? { communication: p.communication } : {}),
    });
  if (intent === "finish" && p.step === "invite") return advance(owner, null);
  if (intent !== p.step) return redirect("/onboarding");
  switch (p.step) {
    case "audience": {
      const audience = form.get("audience");
      if (audience !== "personal" && audience !== "team")
        throw new Response("Invalid audience", { status: 400 });
      return advance(owner, await afterAudience(owner, audience === "personal"));
    }
    case "communication":
      return advance(owner, {
        step: "uses",
        personal: false,
        communication: await communicationPicked(owner, form.getAll("collection").map(String)),
      });
    case "uses": {
      const answer = String(form.get("answer") ?? "").trim();
      if (!answer || answer.length > 2000)
        return data({ error: t("Write a few words about what you need.") }, { status: 400 });
      const selected = await suggestions(owner, answer, p.personal, p.communication);
      return advance(owner, {
        step: "collections",
        personal: p.personal,
        answer,
        selected,
        ...(p.communication ? { communication: p.communication } : {}),
      });
    }
    case "collections":
      return advance(owner, new Set(form.getAll("collection").map(String)));
    case "apps":
      return advance(owner, afterApps(p.personal));
    case "invite": {
      const emails = [
        ...new Set(
          form
            .getAll("email")
            .map((email) => String(email).trim().toLowerCase())
            .filter(Boolean),
        ),
      ];
      const failedEmails: string[] = [];
      if (!emails.length || emails.length > 50)
        return data({ error: t("Could not invite collaborator.") }, { status: 400 });
      for (const email of emails) {
        form.set("email", email);
        try {
          const sent = await sendInvitation(request, owner.user, owner.workspace, form);
          if (!sent.invited) failedEmails.push(email);
        } catch {
          failedEmails.push(email);
        }
      }
      if (failedEmails.length)
        return data({ error: t("Could not invite collaborator."), failedEmails }, { status: 400 });
      return advance(owner, null);
    }
  }
}

const primary =
  "neu-button inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60";
const quiet = "text-sm text-muted-foreground hover:underline disabled:opacity-60";
// A team is also asked how it communicates and whom to invite.
const order = (personal: boolean) =>
  personal
    ? ["audience", "uses", "collections", "apps"]
    : ["audience", "communication", "uses", "collections", "apps", "invite"];
export default function Onboarding() {
  const t = useT();
  const p = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const [personal, setPersonal] = useState<boolean | null>(null);
  const busy = navigation.state !== "idle";
  const title = {
    audience: t("Set up"),
    communication: t("How does your team communicate?"),
    uses: t("What will you use Braino for?"),
    collections: t("Collections"),
    apps: t("Connect your apps"),
    invite: t("Invite your colleagues"),
  }[p.step];
  const skip = (
    <Form method="post">
      <button className={quiet} name="intent" value="skip" disabled={busy} type="submit">
        {t("Skip for now")}
      </button>
    </Form>
  );
  const forward = (
    <button className={primary} type="submit" disabled={busy}>
      {p.step === "uses" && busy && navigation.formData?.get("intent") === "uses"
        ? t("Finding collections…")
        : t("Continue")}
      <ArrowRight className="size-4 rtl:rotate-180" aria-hidden />
    </button>
  );
  const chosen = p.step === "audience" ? personal : p.personal;
  const active = order(chosen ?? false).indexOf(p.step);
  return (
    <section key={p.step} className="mx-auto w-full max-w-3xl space-y-6 px-5 py-8 sm:px-8 sm:py-12">
      <header className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <SetupStep step={active + 1} personal={chosen} />
          {p.step !== "invite" ? skip : null}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      </header>
      {result && "error" in result ? (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      ) : null}
      {p.step === "audience" ? (
        <Form method="post" className="space-y-5">
          <input type="hidden" name="intent" value="audience" />
          <WorkspaceAudience name="audience" personal={personal} onChoose={setPersonal} />
          <div className="flex justify-end">{forward}</div>
        </Form>
      ) : null}
      {p.step === "communication" ? (
        <Form method="post" className="space-y-5">
          <input type="hidden" name="intent" value="communication" />
          <p className="text-sm">
            {t(
              "Pick the apps your team talks and meets in. Braino suggests their collections first.",
            )}
          </p>
          {p.marketplaceUnavailable ? (
            <p className="text-sm">
              {t("The marketplace can't be reached, so only Braino's own collections are listed.")}
            </p>
          ) : null}
          <CommunicationChoices collections={p.collections} base="/collections/add" />
          <div className="flex justify-end">{forward}</div>
        </Form>
      ) : null}
      {p.step === "uses" ? (
        <Form method="post" className="space-y-5">
          <input type="hidden" name="intent" value="uses" />
          <p className="text-sm">
            {t("In your own words. Braino suggests collections from what you write.")}
          </p>
          <UseAnswer answer={p.answer ?? null} maxLength={2000} />
          <div className="flex justify-end">{forward}</div>
        </Form>
      ) : null}
      {p.step === "collections" ? (
        <>
          <div className="space-y-2">
            <Form method="post" className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">{t("From what you wrote")}</span>
              <button
                type="submit"
                name="intent"
                value="change"
                disabled={busy}
                className="text-sm text-primary hover:underline"
              >
                {t("Change")}
              </button>
            </Form>
            <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-sm">
              {p.answer}
            </p>
          </div>
          <p className="text-sm text-muted-foreground">
            {t("Braino grouped what you need by use case. Pick what you'll use for each.")}
          </p>
          {p.marketplaceUnavailable ? (
            <p className="text-sm">
              {t("The marketplace can't be reached, so only Braino's own collections are listed.")}
            </p>
          ) : null}
          <Form method="post" className="space-y-4">
            <input type="hidden" name="intent" value="collections" />
            <CollectionChoices
              collections={p.collections}
              checked={p.selected}
              base="/collections/add"
              submit={(label) => (
                <button type="submit" className={primary} disabled={busy}>
                  {label}
                </button>
              )}
            />
          </Form>
        </>
      ) : null}
      {p.step === "apps" ? (
        <AppConnections
          apps={p.apps}
          githubHref="/integrations/github-app"
          FormComponent={Form}
          failure={result && "failed" in result ? result : undefined}
          next={
            <Form method="post">
              <input type="hidden" name="intent" value="apps" />
              {forward}
            </Form>
          }
        />
      ) : null}
      {p.step === "invite" ? (
        <>
          {p.canEmail ? (
            <Card className="space-y-5 p-5">
              <p className="text-sm text-muted-foreground">
                {t("Email a secure link so they can create their own Braino account.")}
              </p>
              <Form method="post" className="grid gap-4 sm:grid-cols-2">
                <input type="hidden" name="intent" value="invite" />
                <div className="sm:col-span-2">
                  {result && "failedEmails" in result && Array.isArray(result.failedEmails) ? (
                    <InviteAddresses
                      key={result.failedEmails.join(",")}
                      emails={result.failedEmails}
                    />
                  ) : (
                    <InviteAddresses />
                  )}
                </div>
                <RoleSelect value="writer" />
                <WriteTypeSelect />
                <div className="sm:col-span-2 sm:text-end">
                  <button type="submit" className={primary} disabled={busy}>
                    {t("Send invitation")}
                  </button>
                </div>
              </Form>
            </Card>
          ) : (
            <Card className="space-y-3 p-5">
              <p className="text-sm">
                {t("Once email delivery is set up, you can invite your team from Collaborators.")}
              </p>
              {!p.managed ? (
                <Link
                  className="inline-block text-sm text-primary hover:underline"
                  to="/admin/defaults/email"
                >
                  {t("Email delivery")}
                </Link>
              ) : null}
            </Card>
          )}
          <Form method="post" className="flex justify-end">
            <button type="submit" name="intent" value="finish" className={primary} disabled={busy}>
              {t("Skip for now")}
            </button>
          </Form>
        </>
      ) : null}
    </section>
  );
}
