import { useT } from "@braino/shared/i18n/react";
import { AppConnectionPage, PageMain } from "@braino/ui";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { collectionAppsOwner, connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { MAX_FORM_BODY_BYTES, readBoundedUrlEncodedForm } from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";

type Args = { request: Request; params: { collectionId?: string } };

// Only the two pages that list the apps send people here, so only they are returned to.
function returnTo(request: Request) {
  const next = safeReturnPath(new URL(request.url).searchParams.get("next"));
  return next === "/onboarding" ? next : "/collections/connect";
}

export async function loader({ request, params }: Args) {
  const { workspaceId } = await collectionAppsOwner(request);
  const back = returnTo(request);
  const app = (await loadCollectionApps(workspaceId)).find(
    ({ way }) => way.kind === "keys" && way.collectionId === params.collectionId,
  );
  if (!app || app.way.kind !== "keys") throw new Response("Not found", { status: 404 });
  if (app.connected && app.status !== "failed") throw redirect(back);
  return { app: { ...app, way: app.way }, back };
}

export async function action({ request, params }: Args) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403 });
  const who = await collectionAppsOwner(request);
  const form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  if (form.get("collectionId") !== params.collectionId)
    throw new Response("Unknown collection", { status: 400 });
  return connectApp(who, form, returnTo(request), request);
}

export default function ConnectApp() {
  const { app, back } = useLoaderData<typeof loader>();
  const failure = useActionData<typeof action>();
  const t = useT();
  return (
    <PageMain className="max-w-3xl space-y-5 py-6">
      <nav
        aria-label={t("Navigation")}
        className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
      >
        <Link to={back}>{t("Connect your apps")}</Link>
        <span aria-hidden>›</span>
        <span aria-current="page">{app.app}</span>
      </nav>
      <AppConnectionPage app={app} back={back} failure={failure} FormComponent={Form} />
    </PageMain>
  );
}
