import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import {
  AppConnections,
  Card,
  CollectionChoices,
  CommunicationChoices,
  InviteAddresses,
  PageMain,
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
import { WhereTheyRun } from "~/components/agent-runs";
import { RoleSelect, WriteTypeSelect } from "~/components/invitation-fields";
import { RUNS } from "~/lib/agent-runs";
import { connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { sendInvitation } from "~/lib/invitation.server";
import {
  advance,
  afterApps,
  afterAudience,
  choices,
  communicationPicked,
  setupOwner,
  suggestions,
  summaryStep,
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
  if (p.step === "connect") {
    if (intent === "manual" || intent === "paste")
      return advance(owner, summaryStep(p.personal, intent === "paste" ? "" : undefined));
    return redirect("/onboarding");
  }
  if (intent === "manual" && p.step === "uses" && p.agent)
    return advance(owner, {
      step: "uses",
      personal: p.personal,
      ...(p.communication ? { communication: p.communication } : {}),
    });
  if (intent === "connect" && p.step === "apps")
    return connectApp(
      { workspaceId: owner.workspace.id, userId: owner.user.id },
      form,
      "/onboarding",
      request,
    );
  if (intent === "change" && p.step === "collections")
    return advance(owner, {
      step: "uses",
      personal: p.personal,
      answer: p.answer,
      ...(p.agent ? { agent: true } : {}),
      ...(p.communication ? { communication: p.communication } : {}),
    });
  if (intent === "finish" && p.step === "invite") return advance(owner, null);
  if (intent !== p.step) return redirect("/onboarding");
  switch (p.step) {
    case "agent": {
      const run = form.get("run") === "manual" ? "manual" : RUNS.find((r) => r === form.get("run"));
      if (!run) throw new Response("Invalid agent choice", { status: 400 });
      return advance(
        owner,
        p.personal === null ? { step: "audience", run } : afterAudience(p.personal, run),
      );
    }
    case "audience": {
      const audience = form.get("audience");
      if (audience !== "personal" && audience !== "team")
        throw new Response("Invalid audience", { status: 400 });
      return advance(owner, afterAudience(audience === "personal", p.run ?? "manual"));
    }
    case "communication": {
      const communication = communicationPicked(form);
      if (!communication) return data({ error: t("Enter the name of a tool.") }, { status: 400 });
      return advance(owner, { ...p, step: "uses", communication });
    }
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
        ...(p.agent ? { agent: true } : {}),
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
// A team is also asked how it communicates and whom to invite. Connecting an
// agent happens on its own page, as the second half of the audience step.
const order = (personal: boolean) =>
  personal
    ? ["agent", "audience", "uses", "collections", "apps"]
    : ["agent", "audience", "communication", "uses", "collections", "apps", "invite"];
export default function Onboarding() {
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
    uses:
      p.step === "uses" && p.agent
        ? t("Review your agent’s summary")
        : t("What will you use Braino for?"),
    collections: t("Collections"),
    apps: t("Connect your apps"),
    invite: t("Invite your colleagues"),
  }[p.step];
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
    <PageMain key={p.step} className="space-y-6 py-8 sm:py-12">
      <header className="space-y-4">
        <SetupStep step={active + 1} personal={chosen} />
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      </header>
      {result && "error" in result ? (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      ) : null}
      {p.step === "agent" ? (
        <Form method="post" className="space-y-6">
          <input type="hidden" name="intent" value="agent" />
          <p className="text-sm">
            {t(
              "Your agent can summarize which tools you use and how you use them. Braino uses the summary you approve to suggest collections.",
            )}
          </p>
          <WhereTheyRun />
          <button
            type="submit"
            name="run"
            value="manual"
            className="neu-button rounded-lg px-4 py-2 text-sm text-primary"
          >
            {t("Set up manually")}
          </button>
        </Form>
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
          <CommunicationChoices />
          <div className="flex justify-end">{forward}</div>
        </Form>
      ) : null}
      {p.step === "uses" ? (
        <Form key={p.agent ? "agent" : "manual"} method="post" className="space-y-5">
          <input type="hidden" name="intent" value="uses" />
          <p className="text-sm">
            {p.agent
              ? t(
                  "Paste or edit the summary. Check that it explains what you do with each tool before Braino suggests collections.",
                )
              : t("In your own words. Braino suggests collections from what you write.")}
          </p>
          <UseAnswer answer={p.answer ?? null} maxLength={2000} />
          <div className="flex items-center justify-end gap-4">
            {p.agent ? (
              <button type="submit" form="manual" className="text-sm text-primary">
                {t("Set up manually")}
              </button>
            ) : null}
            {forward}
          </div>
        </Form>
      ) : null}
      {p.step === "uses" && p.agent ? (
        <Form id="manual" method="post">
          <input type="hidden" name="intent" value="manual" />
        </Form>
      ) : null}
      {p.step === "collections" ? (
        <>
          <div className="space-y-2">
            <Form method="post" className="flex items-center justify-between gap-3">
              <span className="text-xs text-muted-foreground">
                {p.agent ? t("From your agent’s summary") : t("From what you wrote")}
              </span>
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
          <p className="text-sm text-muted-foreground">{t("Choose which collections to add.")}</p>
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
