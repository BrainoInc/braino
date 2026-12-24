import { withClient } from "@braino/db";
import { getSingleWorkspaceState, getWorkspaceRole } from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { AppConnections, PageHeader, PageMain } from "@braino/ui";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { connectApp, loadCollectionApps } from "~/lib/collection-apps.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { MAX_FORM_BODY_BYTES, readBoundedUrlEncodedForm } from "~/lib/request-body.server";

async function owner(request: Request) {
  const user = await getCurrentUser(request);
  if (!user?.hasSecondFactor || !user.hasName) throw redirect("/");
  return withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    if (
      !state.initialized ||
      (await getWorkspaceRole(client, state.workspace.id, user.id)) !== "owner"
    )
      throw new Response("Owner access required", { status: 403 });
    return { workspaceId: state.workspace.id, userId: user.id };
  });
}
export async function loader({ request }: { request: Request }) {
  return loadCollectionApps((await owner(request)).workspaceId);
}
export async function action({ request }: { request: Request }) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403 });
  const who = await owner(request);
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
