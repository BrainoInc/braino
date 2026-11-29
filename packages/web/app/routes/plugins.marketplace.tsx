import { withClient } from "@braino/db";
import { marketplaceAction, marketplaceView } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { PageMain, PluginMarketplace } from "@braino/ui";
import { Link, data, redirect, useActionData, useLoaderData, useSearchParams } from "react-router";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { metaTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Plugin marketplace") }];
}
async function owner(request: Request) {
  const setup = await loadModelSetup(request);
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  return { workspaceId: setup.workspace.id, userId: setup.userId };
}
export async function loader({ request }: { request: Request }) {
  return marketplaceView(withClient, await owner(request));
}
export async function action({ request }: { request: Request }) {
  const principal = await owner(request);
  if (request.method !== "POST" || request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid request origin", { status: 403 });
  try {
    await marketplaceAction(withClient, principal, await request.formData(), {
      host: pluginHostConnection(),
      encryptionKey: pluginSecretsKey(),
    });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : 502;
    return data({ failed: true }, { status });
  }
  return redirect(`${new URL(request.url).pathname}?saved=1`);
}
export default function MarketplacePage() {
  const model = useLoaderData<typeof loader>();
  const error = useActionData<typeof action>();
  const [params] = useSearchParams();
  const t = useT();
  return (
    <PageMain className="max-w-3xl space-y-4 py-6">
      <Link to="/plugins" className="text-sm underline">
        {t("Plugins")}
      </Link>
      <h1 className="text-2xl font-semibold">{t("Plugin marketplace")}</h1>
      <PluginMarketplace
        data={model}
        status={error ? "failure" : params.has("saved") ? "success" : undefined}
        labels={{
          unavailable: t(
            "The release catalog is unavailable. You can still manage installed plugins.",
          ),
          install: t("Install"),
          update: t("Update"),
          uninstall: t("Uninstall"),
          save: t("Save settings"),
          collections: t("Collections"),
          choose: t("Choose a collection"),
          consent: t(
            "Allow this plugin to sync its records into the selected collection. Anyone who can read the collection can read those records.",
          ),
          grant: t("Allow and start sync"),
          revoke: t("Revoke"),
          sync: t("Sync now"),
          destinations: t("Network access"),
          capabilities: t("Capabilities"),
          installed: t("Installed"),
          upgradeConsent: t(
            "Updating pauses existing collection grants. Review the new release and grant access again.",
          ),
          empty: t("No compatible plugins are available."),
          publisher: t("Publisher"),
          issues: t("Issue tracker"),
          version: t("Version"),
          success: t("Changes saved."),
          failure: t("The request failed. Check the plugin settings and try again."),
        }}
      />
    </PageMain>
  );
}
