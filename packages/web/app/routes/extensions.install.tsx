import { useT } from "@braino/shared/i18n/react";
import { PageHeader, PageMain, PluginMarketplace } from "@braino/ui";
import { Link, redirect, useActionData, useLoaderData } from "react-router";
import { extensionsAction, extensionsView } from "~/lib/extensions.server";
import { marketplaceUrl } from "~/lib/marketplace";
import { marketplaceLabels } from "~/lib/marketplace-labels";
import { metaTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Install an extension") }];
}

/**
 * Where the marketplace's Install button lands (by way of
 * /extensions/marketplace?plugin=<id>, the address every released instance
 * knows): one extension from this instance's own signed catalog, with the
 * access it asks for. Nothing installs from the link itself. A signed-in owner
 * reviews the access and confirms, and the confirmation is a form posted from
 * this page that names the release reviewed (lib/extensions.server.ts).
 */
export async function loader({ request }: { request: Request }) {
  const model = await extensionsView(request);
  const id = new URL(request.url).searchParams.get("plugin") ?? "";
  const plugin = model.plugins.find((p) => p.id === id);
  // Installed and up to date: nothing to confirm, so show it where it's managed.
  if (plugin?.installationId && !plugin.releaseKey)
    throw redirect(`/extensions/installed?${new URLSearchParams({ plugin: id })}`);
  return { ...model, id, plugins: plugin ? [plugin] : [] };
}

export async function action({ request }: { request: Request }) {
  return extensionsAction(request);
}

export default function InstallExtension() {
  const model = useLoaderData<typeof loader>();
  const error = useActionData<typeof action>();
  const t = useT();
  const listing = marketplaceUrl({
    view: "discover",
    plugin: model.id || undefined,
    workspace: model.origin,
  });
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        title={t("Install an extension")}
        breadcrumb={
          <nav
            aria-label={t("Navigation")}
            className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
          >
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <Link to="/admin">{t("Admin")}</Link>
            <span aria-hidden>›</span>
            <Link to="/extensions/installed">{t("Extensions")}</Link>
          </nav>
        }
      >
        <p className="text-xs text-muted-foreground">
          {t("Review what the extension can reach, then install it in this workspace.")}
        </p>
      </PageHeader>
      {model.plugins.length ? (
        <PluginMarketplace
          hideViews
          LinkComponent={Link}
          data={model}
          initialPlugin={model.id}
          initialView="discover"
          status={error ? "failure" : undefined}
          labels={marketplaceLabels(t)}
          backLink={{ to: listing, label: t("Extension marketplace") }}
        />
      ) : (
        <p className="neu-well rounded-md px-4 py-3 text-sm text-muted-foreground">
          {model.catalogUnavailable
            ? t("The release catalog is unavailable.")
            : t(
                "This instance's signed catalog has no release of that extension it can install.",
              )}{" "}
          <a href={listing} className="font-semibold text-primary hover:underline">
            {t("Extension marketplace")}
          </a>
        </p>
      )}
    </PageMain>
  );
}
