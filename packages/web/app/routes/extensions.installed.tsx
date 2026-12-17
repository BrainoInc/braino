import { useT } from "@braino/shared/i18n/react";
import { PageHeader, PageMain, PluginMarketplace } from "@braino/ui";
import { Link, useActionData, useLoaderData, useSearchParams } from "react-router";
import { extensionsAction, extensionsView } from "~/lib/extensions.server";
import { marketplaceUrl } from "~/lib/marketplace";
import { marketplaceLabels } from "~/lib/marketplace-labels";
import { defaultsPath } from "~/lib/plugin-catalog";
import { metaTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Installed extensions") }];
}

/**
 * The extensions this instance installed: their settings, keys, the
 * collections they fill, updates, and removal. Finding new ones is the
 * marketplace's job (decision_01M9B6JG2RQZWKDR34M6P7TZG7), so this page has no
 * catalog of its own; it links there instead.
 */
export async function loader({ request }: { request: Request }) {
  return extensionsView(request);
}

export async function action({ request }: { request: Request }) {
  return extensionsAction(request);
}

export default function InstalledExtensions() {
  const model = useLoaderData<typeof loader>();
  const error = useActionData<typeof action>();
  const [params] = useSearchParams();
  const t = useT();
  const selectedId = error?.plugin ?? params.get("plugin") ?? undefined;
  const selected = model.plugins.find((p) => p.id === selectedId && p.installationId);
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        title={t("Installed extensions")}
        actions={
          <a
            href={marketplaceUrl({ workspace: model.origin })}
            className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold"
          >
            {t("Extension marketplace")}
          </a>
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
                <Link to="/extensions/installed">{t("Extensions")}</Link>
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
          {t("Find extensions on the marketplace; it sends you back here to install them.")}
        </p>
      </PageHeader>
      <PluginMarketplace
        hideViews
        LinkComponent={Link}
        data={model}
        initialPlugin={selectedId}
        initialView="installed"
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
