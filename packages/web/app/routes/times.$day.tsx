import { withClient } from "@braino/db";
import { getSingleWorkspaceState, loadTimesEdition } from "@braino/host";
import { TimesEditionView } from "@braino/ui";
import { Link, redirect, useLoaderData } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

export function meta({
  data,
  matches,
}: { data?: { title?: string }; matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: data?.title ?? t("Braino Times") }];
}

export async function loader({ request, params }: { request: Request; params: { day?: string } }) {
  const day = params.day ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Response("Edition not found.", { status: 404 });
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw redirect("/");
  const user = await getCurrentUser(request);
  const edition = await withClient((client) =>
    loadTimesEdition(client, {
      workspaceId: state.workspace.id,
      day,
      userId: user?.id ?? null,
    }),
  );
  if (edition.kind !== "edition") throw new Response("Edition not found.", { status: 404 });
  const t = await requestTranslator(request);
  return {
    ...edition,
    title: t("The {workspace} Times", { workspace: state.workspace.name }),
    date: new Intl.DateTimeFormat(t.locale, {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(new Date(`${edition.day}T12:00:00.000Z`)),
    workspaceHandle: state.workspace.handle,
  };
}

export default function TimesEditionPage() {
  const edition = useLoaderData() as Awaited<ReturnType<typeof loader>>;
  return (
    <TimesEditionView
      LinkComponent={Link}
      title={edition.title}
      date={edition.date}
      publicEdition={edition.public}
      workspaceHandle={edition.workspaceHandle}
      workspaceHref="/"
      startHref="/"
      stories={edition.stories}
      numbers={edition.numbers}
    />
  );
}
