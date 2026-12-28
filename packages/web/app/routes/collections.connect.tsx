import { useT } from "@braino/shared/i18n/react";
import { AppConnections, PageHeader, PageMain } from "@braino/ui";
import { Form, Link, useActionData, useLoaderData } from "react-router";
import { collectionAppsOwner, connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { connectAppHref } from "~/lib/connect-app-href";
import { MAX_FORM_BODY_BYTES, readBoundedUrlEncodedForm } from "~/lib/request-body.server";

export async function loader({ request }: { request: Request }) {
  return loadCollectionApps((await collectionAppsOwner(request)).workspaceId);
}
export async function action({ request }: { request: Request }) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403 });
  const who = await collectionAppsOwner(request);
  const form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  return connectApp(who, form, "/collections/connect", request);
}
export default function ConnectApps() {
  const apps = useLoaderData<typeof loader>();
  const failure = useActionData<typeof action>();
  const t = useT();
  return (
    <PageMain className="space-y-5 py-6">
      <PageHeader title={t("Connect your apps")} />
      <AppConnections
        apps={apps}
        githubHref="/integrations/github-app"
        connectHref={(id) => connectAppHref(id, "/collections/connect")}
        FormComponent={Form}
        failure={failure}
        next={
          <Link className="text-sm text-primary" to="/">
            {t("Continue")}
          </Link>
        }
      />
    </PageMain>
  );
}
