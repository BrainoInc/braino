import { publicMarketplaceDirectory } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { PageHeader, PageMain, PluginMarketplace } from "@braino/ui";
import { Link, useLoaderData, useSearchParams } from "react-router";
import { withBuiltInPlugins } from "~/lib/built-in-plugins";
import { marketplaceLabels } from "~/lib/marketplace-labels";
import { metaTranslator } from "~/locales/catalog";

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Extension marketplace") }];
}

export async function loader() {
  return publicMarketplaceDirectory();
}

export default function PublicDirectory() {
  const data = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const t = useT();
  const view = params.get("view") === "publish" ? "publish" : "discover";
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        title={t("Extension marketplace")}
        breadcrumb={
          <nav
            aria-label={t("Navigation")}
            className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
          >
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <Link to="/extensions/directory">{t("Public directory")}</Link>
          </nav>
        }
      />
      <PluginMarketplace
        key={view}
        directoryOnly
        LinkComponent={Link}
        data={{ ...data, plugins: withBuiltInPlugins(t, data.plugins) }}
        initialView={view}
        initialPlugin={params.get("plugin") ?? undefined}
        labels={{ ...marketplaceLabels(t), unavailable: t("The release catalog is unavailable.") }}
      />
    </PageMain>
  );
}
