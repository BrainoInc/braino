import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import {
  AppConnections,
  Card,
  CollectionChoices,
  InviteAddresses,
  PageMain,
  SetupStep,
  WorkspaceAudience,
} from "@braino/ui";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Form,
  Link,
  data,
  redirect,
  useActionData,
  useLoaderData,
  useNavigation,
  useRevalidator,
} from "react-router";
import { WhereTheyRun } from "~/components/agent-runs";
import { RoleSelect, WriteTypeSelect } from "~/components/invitation-fields";
import { SetupActions, ToolListPrompt } from "~/components/setup-actions";
import { RUNS } from "~/lib/agent-runs";
import { connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { sendInvitation } from "~/lib/invitation.server";
import {
  advance,
  afterApps,
  choices,
  continueSetup,
  setupConnection,
  setupOwner,
  suggestions,
} from "~/lib/onboarding.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import {
  MAX_TOOLS,
  type SetupTool,
  TOOL_NAME_LIMIT,
  TOOL_USE_LIMIT,
  readTools,
} from "~/lib/setup-tools";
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
  if (p.step === "uses" || p.step === "communication")
    return {
      ...p,
      step: "uses" as const,
      workspace: owner.workspace.handle,
      connection: !p.tools && p.answer === undefined ? await setupConnection(owner) : undefined,
    };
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
  if (
    intent === "skip" &&
    (form.get("from") === p.step || (p.step === "communication" && form.get("from") === "uses")) &&
    (p.step === "agent" ||
      p.step === "connect" ||
      p.step === "uses" ||
      p.step === "communication" ||
      p.step === "audience")
  ) {
    return advance(owner, {
      step: "collections",
      personal: "personal" in p ? (p.personal ?? owner.personalUse) : owner.personalUse,
      selected: [],
    });
  }
  if (p.step === "connect")
    return intent === "continue" ? continueSetup(owner) : redirect("/onboarding");
  if (intent === "connect" && p.step === "apps")
    return connectApp(
      { workspaceId: owner.workspace.id, userId: owner.user.id },
      form,
      "/onboarding",
      request,
    );
  if (intent === "change" && p.step === "collections" && (p.tools || p.answer))
    return advance(owner, {
      step: "uses",
      personal: p.personal,
      answer: p.answer,
      tools: p.tools,
      ...(p.communication ? { communication: p.communication } : {}),
    });
  if (intent === "finish" && p.step === "invite") return advance(owner, null);
  if (intent !== p.step && !(p.step === "communication" && intent === "uses"))
    return redirect("/onboarding");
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
    case "communication":
    case "uses": {
      const answer = String(form.get("answer") ?? "").trim();
      const names = form.getAll("tool");
      const uses = form.getAll("usage");
      const tools = readTools(
        names
          .map((name, i) => ({ name, use: uses[i] }))
          .filter((row) => row.name !== "" || row.use !== ""),
      );
      if (!tools || names.length !== uses.length)
        return data(
          { error: t("Give each tool a different name and describe how you use it.") },
          { status: 400 },
        );
      if ((!answer && !tools.length) || answer.length > 2000)
        return data(
          { error: t("Add a tool, describe your work, or choose Skip.") },
          { status: 400 },
        );
      const selected = await suggestions(owner, answer, p.personal, tools, p.communication);
      return advance(owner, {
        step: "collections",
        personal: p.personal,
        tools,
        answer,
        selected,
        communication: p.communication,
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
const order = ["agent", "uses", "collections", "apps", "invite"];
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
    uses: t("How you work"),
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
  const chosen = p.step === "audience" ? personal : p.personal;
  const active = Math.max(0, order.indexOf(p.step));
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
          <p className="text-sm">
            {t(
              "Your agent lists which tools you use and how you use them. Review the list to get recommendations, or skip to choose collections yourself.",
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
      {p.step === "uses" ? <ToolReview {...p} busy={busy} /> : null}
      {p.step === "collections" ? (
        <>
          {p.tools?.length || p.answer ? (
            <div className="space-y-2">
              <Form method="post" className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold">{t("How you work")}</span>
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
              {p.tools?.length ? (
                <ul className="flex flex-wrap gap-2">
                  {p.tools.map((tool) => (
                    <li
                      className="rounded-md bg-muted px-3 py-1 text-sm break-words"
                      key={tool.name}
                    >
                      {tool.name}
                    </li>
                  ))}
                </ul>
              ) : null}
              {p.answer && (
                <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-sm">
                  {p.answer}
                </p>
              )}
            </div>
          ) : null}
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

// Continue can precede the agent's reply. The first edit gives control to
// the owner, even when an outstanding revalidation finishes a moment later.
function ToolReview({
  workspace,
  connection,
  personal,
  tools,
  answer,
  busy,
}: Extract<Awaited<ReturnType<typeof loader>>, { step: "uses" }> & { busy: boolean }) {
  const t = useT();
  const [edited, setEdited] = useState<{ rows: (SetupTool & { id: string })[]; notes: string }>();
  const { revalidate, state } = useRevalidator();
  const pending = !tools && answer === undefined && !edited;
  useEffect(() => {
    if (!pending || state !== "idle" || busy) return;
    const id = setTimeout(() => revalidate(), 2500);
    return () => clearTimeout(id);
  }, [pending, state, busy, revalidate]);
  const rows = edited?.rows ?? tools?.map((tool) => ({ ...tool, id: tool.name })) ?? [];
  const notes = edited?.notes ?? answer ?? "";
  const edit = (index: number, change: Partial<SetupTool>) =>
    setEdited({ notes, rows: rows.map((r, i) => (index === i ? { ...r, ...change } : r)) });
  const field =
    "block w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary";
  return (
    <Form method="post" className="space-y-5">
      <p className="text-sm" aria-live="polite">
        {pending
          ? t("Your agent’s list will appear here, or you can add tools yourself.")
          : t("Edits here only affect your collection recommendations.")}
      </p>
      {pending ? (
        <ToolListPrompt workspace={workspace} connection={connection} personal={personal} />
      ) : null}
      <Card className="space-y-4 p-5">
        {rows.map((row, i) => (
          <div key={row.id} className="grid items-end gap-3 sm:grid-cols-[1fr_2fr_auto]">
            <label className="space-y-1 text-sm">
              <span>{t("Tool")}</span>
              <input
                name="tool"
                className={field}
                value={row.name}
                required
                maxLength={TOOL_NAME_LIMIT}
                onChange={(e) => edit(i, { name: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span>{t("How you use it")}</span>
              <input
                name="usage"
                className={field}
                value={row.use}
                required
                maxLength={TOOL_USE_LIMIT}
                onChange={(e) => edit(i, { use: e.target.value })}
              />
            </label>
            <button
              type="button"
              className="min-h-10 text-sm text-primary"
              onClick={() => setEdited({ notes, rows: rows.filter((_, j) => j !== i) })}
            >
              {t("Remove")}
            </button>
          </div>
        ))}
        <button
          type="button"
          disabled={rows.length >= MAX_TOOLS}
          className="text-sm font-semibold text-primary"
          onClick={() =>
            setEdited({ notes, rows: [...rows, { id: crypto.randomUUID(), name: "", use: "" }] })
          }
        >
          {t("Add tool")}
        </button>
        <label className="block space-y-2 text-sm">
          <span>{t("What would you like Braino to remember? (optional)")}</span>
          <textarea
            className={field}
            rows={2}
            name="answer"
            maxLength={2000}
            value={notes}
            onChange={(e) => setEdited({ rows, notes: e.target.value })}
          />
        </label>
      </Card>
      <SetupActions
        step="uses"
        disabled={!rows.length && !notes.trim()}
        status={pending && connection === "connected" ? t("Agent connected") : undefined}
      />
    </Form>
  );
}
