import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import {
  AppConnections,
  Card,
  CollectionChoices,
  CommunicationChoices,
  InviteAddresses,
  PageMain,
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
import { WhereTheyRun } from "~/components/agent-runs";
import { RoleSelect, WriteTypeSelect } from "~/components/invitation-fields";
import { SetupActions } from "~/components/setup-actions";
import { RUNS } from "~/lib/agent-runs";
import { connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { connectAppHref } from "~/lib/connect-app-href";
import { sendInvitation } from "~/lib/invitation.server";
import {
  advance,
  afterApps,
  choices,
  communicationPicked,
  setupOwner,
  showCollections,
  suggestedChannels,
} from "~/lib/onboarding.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { useRefreshOnRestore } from "~/lib/setup-navigation";
import { canSendEmail } from "~/lib/workspace-email.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Set up") }];
}

export async function loader({ request }: { request: Request }) {
  const owner = await setupOwner(request);
  const p = owner.progress;
  if (p.step === "connect")
    throw redirect(`/workspaces/${owner.workspace.handle}/agent?run=${p.run}`);
  if (p.step === "apps")
    return {
      step: p.step,
      personal: p.personal,
      apps: await loadCollectionApps(owner.workspace.id),
    };
  if (p.step === "invite")
    return { ...p, canEmail: await canSendEmail(), managed: providersManaged() };
  if (p.step === "uses" && p.personal) throw await showCollections(owner, p);
  if (p.step === "communication" || p.step === "uses")
    return {
      step: "communication" as const,
      personal: p.personal,
      communication: suggestedChannels(p),
    };
  if (p.step !== "collections") return p;
  const catalog = await choices(owner);
  return {
    step: p.step,
    personal: p.personal,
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
  if (
    intent === "skip" &&
    form.get("from") === p.step &&
    (p.step === "agent" || p.step === "connect" || p.step === "audience")
  ) {
    return advance(owner, {
      step: "collections",
      personal: "personal" in p ? (p.personal ?? owner.personalUse) : owner.personalUse,
      selected: [],
    });
  }
  if (p.step === "connect") {
    if (intent !== "continue" || !p.tools?.length) return redirect("/onboarding");
    if (p.personal) return showCollections(owner, p);
    return advance(owner, {
      step: "communication",
      personal: false,
      tools: p.tools,
      answer: p.answer,
    });
  }
  if (intent === "connect" && p.step === "apps")
    return connectApp(
      { workspaceId: owner.workspace.id, userId: owner.user.id },
      form,
      "/onboarding",
      request,
    );
  if (intent === "channels" && p.step === "collections" && !p.personal)
    return advance(owner, {
      step: "communication",
      personal: false,
      tools: p.tools,
      answer: p.answer,
      communication: p.communication,
    });
  if (p.step === "communication" || (p.step === "uses" && !p.personal)) {
    if (intent === "skip" && form.get("from") === "communication") return showCollections(owner, p);
    if (intent !== "communication") return redirect("/onboarding");
    const communication = communicationPicked(form);
    if (!communication) return data({ error: t("Enter a channel name.") }, { status: 400 });
    return showCollections(owner, { ...p, communication });
  }
  if (intent === "finish" && p.step === "invite") return advance(owner, null);
  if (intent !== p.step || p.step === "uses") return redirect("/onboarding");
  switch (p.step) {
    case "agent": {
      const run = RUNS.find((r) => r === form.get("run"));
      if (!run) throw new Response("Invalid agent choice", { status: 400 });
      return advance(
        owner,
        p.personal === null
          ? { step: "audience", run }
          : { step: "connect", run, personal: p.personal },
      );
    }
    case "audience": {
      const audience = form.get("audience");
      if (audience !== "personal" && audience !== "team")
        throw new Response("Invalid audience", { status: 400 });
      return advance(owner, {
        step: "connect",
        personal: audience === "personal",
        run: RUNS.includes(p.run) ? p.run : "local",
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
export { setupHeaders as headers } from "~/lib/setup-navigation";

export default function Onboarding() {
  useRefreshOnRestore();
  const t = useT();
  const p = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const [personal, setPersonal] = useState<boolean | null>(null);
  const busy = navigation.state !== "idle";
  const title = {
    agent: t("Connect your agent"),
    audience: t("Set up"),
    communication: t("How does your team communicate?"),
    collections: t("Collections"),
    apps: t("Connect your apps"),
    invite: t("Invite your colleagues"),
  }[p.step];
  const forward = (
    <button className={primary} type="submit" disabled={busy}>
      {t("Continue")}
      <ArrowRight className="size-4 rtl:rotate-180" aria-hidden />
    </button>
  );
  return (
    <PageMain key={p.step} className="space-y-6 py-8 sm:py-12">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      {result && "error" in result ? (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      ) : null}
      {p.step === "agent" ? (
        <Form method="post" className="space-y-6">
          <p className="text-sm">
            {t(
              "Your agent lists which tools you use and how you use them. Approve the list in your agent’s chat for recommendations, or skip to choose collections yourself.",
            )}
          </p>
          <WhereTheyRun />
          <SetupActions step="agent" />
        </Form>
      ) : null}
      {p.step === "audience" ? (
        <Form method="post" className="space-y-5">
          <WorkspaceAudience name="audience" personal={personal} onChoose={setPersonal} />
          <SetupActions step="audience" />
        </Form>
      ) : null}
      {p.step === "communication" ? (
        <Form method="post" className="space-y-5">
          <CommunicationChoices selected={p.communication} />
          <SetupActions step="communication" />
        </Form>
      ) : null}
      {p.step === "collections" ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">{t("Choose which collections to add.")}</p>
            {!p.personal ? (
              <Form method="post">
                <button
                  type="submit"
                  name="intent"
                  value="channels"
                  disabled={busy}
                  className="text-primary hover:underline"
                >
                  {t("Choose communication channels")}
                </button>
              </Form>
            ) : null}
          </div>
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
              included={p.included}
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
          connectHref={(id) => connectAppHref(id, "/onboarding")}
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
            <input type="hidden" name="intent" value="finish" />
            {forward}
          </Form>
        </>
      ) : null}
    </PageMain>
  );
}
