import { withClient } from "@braino/db";
import { collectionCatalog } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { CollectionCatalog, PageHeader, PageMain, catalogCollection } from "@braino/ui";
import { Form, Link, useLoaderData } from "react-router";
import { loadModelSetup } from "~/lib/model-setup.server";
import { canStartGuide, holdsLegacyDecisions } from "~/lib/onboarding.server";
import { metaTranslator } from "~/locales/catalog";

/**
 * /collections/add — every collection the workspace can add: Braino's own,
 * made from its templates, and the reviewed ones in the marketplace. Searching
 * is the way in; each opens its page, where the owner adds it.
 */
export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Add a collection") }];
}

export async function loader({ request }: { request: Request }) {
  const setup = await loadModelSetup(
    request,
    `/?${new URLSearchParams({ next: "/collections/add" })}`,
  );
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  const catalog = await collectionCatalog();
  const { marketplaceUnavailable } = catalog;
  // Decisions is not offered beside the four older decision logs.
  const legacy = await withClient((client) => holdsLegacyDecisions(client, setup.workspace.id));
  const releases = catalog.releases.filter(
    (release) => !(legacy && release.collection.template === "decisions"),
  );
  return {
    canStartGuide: await canStartGuide(setup.workspace.id, setup.userId, setup.ready),
    marketplaceUnavailable,
    collections: releases.map((release) => catalogCollection(release.collection, release.listing)),
  };
}

export default function AddCollection() {
  const { collections, marketplaceUnavailable, canStartGuide } = useLoaderData<typeof loader>();
  const t = useT();
  return (
    <PageMain className="space-y-5 py-6">
      <PageHeader
        title={t("Add a collection")}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <Link className="text-sm text-primary" to="/collections/connect">
              {t("Connect your apps")}
            </Link>
            {canStartGuide ? (
              <Form method="post" action="/onboarding">
                <button
                  type="submit"
                  name="intent"
                  value="start"
                  className="neu-button rounded-md px-3 py-2 text-sm font-semibold text-primary"
                >
                  {t("Suggest collections")}
                </button>
              </Form>
            ) : null}
          </div>
        }
        breadcrumb={
          <nav
            aria-label={t("Navigation")}
            className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
          >
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <span aria-current="page">{t("Add a collection")}</span>
          </nav>
        }
      >
        <p className="text-xs text-muted-foreground">
          {t("Search for an app you use or what you want to keep track of.")}
        </p>
      </PageHeader>
      {marketplaceUnavailable ? (
        <p className="text-xs text-muted-foreground">
          {t("The marketplace can't be reached, so only Braino's own collections are listed.")}
        </p>
      ) : null}
      <CollectionCatalog
        collections={collections}
        LinkComponent={Link}
        hrefFor={(collection) => `/collections/add/${collection.id}`}
      />
    </PageMain>
  );
}
