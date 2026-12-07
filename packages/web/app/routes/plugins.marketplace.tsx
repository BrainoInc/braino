import { withClient } from "@braino/db";
import { marketplaceAction, marketplaceView } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { PageHeader, PageMain, PluginMarketplace } from "@braino/ui";
import { Link, data, redirect, useActionData, useLoaderData, useSearchParams } from "react-router";
import { marketplaceLabels } from "~/lib/marketplace-labels";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { defaultsPath } from "~/lib/plugin-catalog";
import { metaTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Extension marketplace") }];
}
async function owner(request: Request) {
  const { search } = new URL(request.url);
  const setup = await loadModelSetup(
    request,
    `/?${new URLSearchParams({ next: `/extensions/marketplace${search}` })}`,
  );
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
  const form = await request.formData();
  const plugin = String(form.get("pluginId") ?? "");
  try {
    await marketplaceAction(withClient, principal, form, {
      host: pluginHostConnection(),
      encryptionKey: pluginSecretsKey(),
    });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : 502;
    return data({ failed: true, plugin }, { status });
  }
  const query = new URLSearchParams({
    saved: "1",
    plugin,
    view: form.get("intent") === "uninstall" ? "discover" : "installed",
  });
  return redirect(`${new URL(request.url).pathname}?${query}`);
}
export default function MarketplacePage() {
  const model = useLoaderData<typeof loader>();
  const error = useActionData<typeof action>();
  const [params] = useSearchParams();
  const t = useT();
  const view = params.get("view");
  const selectedId = error?.plugin ?? params.get("plugin") ?? undefined;
  const selected = model.plugins.find((p) => p.id === selectedId);
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        title={t("Extension marketplace")}
        actions={
          <Link
            to="/extensions/directory"
            className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold"
          >
            {t("Public directory")}
          </Link>
        }
        breadcrumb={
          <nav
            aria-label={t("Navigation")}
            className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
          >
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <Link to="/admin">{t("Admin")}</Link>
            <span aria-hidden>›</span>
            {selected ? (
              <>
                <Link to={view === "installed" ? "?view=installed" : "?view=discover"}>
                  {t("Extensions")}
                </Link>
                <span aria-hidden>›</span>
                <span aria-current="page">{selected.name}</span>
              </>
            ) : (
              <span aria-current="page">{t("Extensions")}</span>
            )}
          </nav>
        }
      >
        <p className="text-xs text-muted-foreground">
          {t("Add sources and more providers from the marketplace.")}
        </p>
      </PageHeader>
      <PluginMarketplace
        key={view ?? "discover"}
        LinkComponent={Link}
        data={model}
        initialPlugin={selectedId}
        initialView={view === "installed" || view === "publish" ? view : "discover"}
        status={error ? "failure" : params.has("saved") ? "success" : undefined}
        labels={marketplaceLabels(t)}
        defaultsPath={(plugin) =>
          defaultsPath(
            plugin.capabilities.includes("chat.complete") ? "chat" : "embedding",
            plugin.id,
          )
        }
      />
    </PageMain>
  );
}
