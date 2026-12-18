import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { Card, type CatalogCollection, CollectionRow, UseCaseSection, byUseCase } from "@braino/ui";
import { ArrowRight, Check, ExternalLink, UserRound, UsersRound } from "lucide-react";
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
import { InvitationFields } from "~/components/invitation-fields";
import { sendInvitation } from "~/lib/invitation.server";
import { advance, afterApps, choices, setupOwner, suggestions } from "~/lib/onboarding.server";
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
  if (intent === "skip") return advance(owner, null);
  if (intent === "change" && p.step === "collections")
    return advance(owner, { step: "uses", personal: p.personal, answer: p.answer });
  if (intent === "finish" && p.step === "invite") return advance(owner, null);
  if (intent !== p.step) return redirect("/onboarding");
  switch (p.step) {
    case "audience": {
      const audience = form.get("audience");
      if (audience !== "personal" && audience !== "team")
        throw new Response("Invalid audience", { status: 400 });
      return advance(owner, { step: "uses", personal: audience === "personal" });
    }
    case "uses": {
      const answer = String(form.get("answer") ?? "").trim();
      if (!answer || answer.length > 2000)
        return data({ error: t("Write a few words about what you need.") }, { status: 400 });
      const selected = await suggestions(owner, answer, p.personal);
      return advance(owner, { step: "collections", personal: p.personal, answer, selected });
    }
    case "collections":
      return advance(owner, new Set(form.getAll("collection").map(String)));
    case "apps":
      return advance(owner, afterApps(p.personal));
    case "invite": {
      try {
        return await sendInvitation(request, owner.user, owner.workspace, form);
      } catch {
        return data({ error: t("Could not invite collaborator.") }, { status: 400 });
      }
    }
  }
}

const primary =
  "neu-button inline-flex min-h-10 items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60";
const quiet = "text-sm text-muted-foreground hover:underline disabled:opacity-60";
const order = ["audience", "uses", "collections", "apps", "invite"];
function CollectionPicker({
  collections,
  selected,
}: { collections: CatalogCollection[]; selected: string[] }) {
  const t = useT();
  const [chosen, setChosen] = useState(selected);
  const groups = byUseCase(collections);
  const rank = (c: CatalogCollection) =>
    selected.includes(c.id) ? selected.indexOf(c.id) : Number.POSITIVE_INFINITY;
  const recommendations = groups
    .filter((g) => g.collections.some((c) => selected.includes(c.id)))
    .sort((a, b) => Math.min(...a.collections.map(rank)) - Math.min(...b.collections.map(rank)));
  const rest = groups.filter((g) => !recommendations.includes(g));
  const section = (group: (typeof groups)[number]) => (
    <Card key={group.useCase} className="px-4 py-3 sm:px-5">
      <UseCaseSection
        useCase={group.useCase}
        collections={group.collections.sort((a, b) => rank(a) - rank(b))}
        keep={chosen}
        row={(collection) => (
          <CollectionRow
            collection={collection}
            choose={{
              checked: chosen.includes(collection.id),
              onChange: () =>
                setChosen((current) =>
                  current.includes(collection.id)
                    ? current.filter((id) => id !== collection.id)
                    : [...current, collection.id],
                ),
            }}
          />
        )}
      />
    </Card>
  );
  return (
    <div className="space-y-4">
      {recommendations.length ? (
        recommendations.map(section)
      ) : (
        <p className="text-sm">
          {t("Nothing more to suggest from that. Add collections any time.")}
        </p>
      )}
      {rest.length > 0 ? (
        <details className="space-y-4">
          <summary className="cursor-pointer text-sm font-semibold text-primary">
            {t("Browse every use case")}
          </summary>
          {rest.map(section)}
        </details>
      ) : null}
    </div>
  );
}

export default function Onboarding() {
  const t = useT();
  const p = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const title = {
    audience: t("Is this workspace for personal use or for a team?"),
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
        : p.step === "apps" && p.personal
          ? t("Open workspace")
          : t("Continue")}
      <ArrowRight className="size-4 rtl:rotate-180" aria-hidden />
    </button>
  );
  const active = order.indexOf(p.step);
  return (
    <section key={p.step} className="mx-auto w-full max-w-3xl space-y-6 px-5 py-8 sm:px-8 sm:py-12">
      <header className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <span className="font-mono text-xs text-muted-foreground">
            {"Braino › "}
            {t("Set up")}
          </span>
          {p.step !== "invite" ? skip : null}
        </div>
        <div className="flex gap-1.5" aria-hidden>
          {order.slice(0, p.step !== "audience" && p.personal ? 4 : 5).map((step, index) => (
            <span
              key={step}
              className={`h-1 flex-1 rounded-full ${index <= active ? "bg-primary" : "bg-border"}`}
            />
          ))}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      </header>
      {result && "error" in result ? (
        <p className="text-sm text-destructive" role="alert">
          {result.error}
        </p>
      ) : null}
      {p.step === "audience" ? (
        <Form method="post" className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="intent" value="audience" />
          {[
            { label: t("Personal use"), value: "personal", icon: UserRound },
            { label: t("A team"), value: "team", icon: UsersRound },
          ].map(({ label, value, icon: Icon }) => (
            <button
              key={value}
              type="submit"
              name="audience"
              value={value}
              disabled={busy}
              className="neu-button group flex min-h-32 flex-col items-start justify-between gap-5 rounded-lg bg-card p-6 text-start text-foreground hover:text-primary focus-visible:outline-primary disabled:opacity-60"
            >
              <Icon className="size-7 text-primary" aria-hidden />
              <span className="flex w-full items-center justify-between gap-3 font-semibold">
                {label}
                <ArrowRight className="size-4 text-primary rtl:rotate-180" aria-hidden />
              </span>
            </button>
          ))}
        </Form>
      ) : null}
      {p.step === "uses" ? (
        <Form method="post" className="space-y-5">
          <input type="hidden" name="intent" value="uses" />
          <label className="block space-y-3">
            <span className="block text-sm">
              {t("In your own words. Braino suggests collections from what you write.")}
            </span>
            <textarea
              className="neu-well w-full rounded-lg px-4 py-3 text-base"
              name="answer"
              rows={5}
              aria-label={title}
              required
              maxLength={2000}
              defaultValue={p.answer}
            />
          </label>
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
            <CollectionPicker collections={p.collections} selected={p.selected} />
            <div className="sticky bottom-0 flex justify-end bg-background py-4">{forward}</div>
          </Form>
        </>
      ) : null}
      {p.step === "apps" ? (
        <>
          <p className="text-sm text-muted-foreground">
            {t("Braino only reads from them. You choose what each one shares.")}
          </p>
          <Card className="divide-y divide-border px-5">
            {p.apps.map((app) => (
              <div
                key={app.href}
                className="flex flex-wrap items-center justify-between gap-4 py-5"
              >
                <div className="min-w-0 flex-1">
                  <h2 className="font-semibold">{app.name}</h2>
                  <p className="text-sm text-muted-foreground">
                    {t("Fills {collections}", {
                      collections: new Intl.ListFormat(t.locale).format(app.collections),
                    })}
                  </p>
                </div>
                <a
                  href={app.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="neu-button inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-semibold text-primary"
                >
                  {t("Connect {app}", { app: app.name })}
                  <ExternalLink className="size-4" aria-hidden />
                </a>
              </div>
            ))}
          </Card>
          <Form method="post" className="flex justify-end">
            <input type="hidden" name="intent" value="apps" />
            {forward}
          </Form>
        </>
      ) : null}
      {p.step === "invite" ? (
        <>
          {p.canEmail ? (
            <Card className="space-y-5 p-5">
              <p className="text-sm text-muted-foreground">
                {t("Email a secure link so they can create their own Braino account.")}
              </p>
              {result && "invited" in result && result.invited ? (
                <output className="flex items-center gap-2 text-sm">
                  <Check className="size-4 text-primary" aria-hidden />
                  {t("Invitation sent to {email}.", { email: result.invited })}
                </output>
              ) : null}
              <Form
                key={result && "invited" in result ? result.invited : "invite"}
                method="post"
                className="grid gap-4 sm:grid-cols-2"
              >
                <input type="hidden" name="intent" value="invite" />
                <InvitationFields />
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
              {t("Open workspace")}
            </button>
          </Form>
        </>
      ) : null}
    </section>
  );
}
