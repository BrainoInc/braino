import { withClient } from "@braino/db";
import {
  addCollection,
  collectionAppNeeds,
  collectionCatalog,
  connectCollectionApp,
} from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CollectionPage, PageMain, catalogCollection } from "@braino/ui";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { metaTranslator } from "~/locales/catalog";

/**
 * /collections/add/<listing> — one collection before it is added, with Add.
 * A collection an app fills is then connected: Braino's own through their
 * integrations, a marketplace one right here (?connect=<collection id>), with
 * the keys its app's plugin asks for, then the first import.
 */
export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  return [{ title: metaTranslator(matches)("Add a collection") }];
}

async function owner(request: Request, listingId: string) {
  const setup = await loadModelSetup(
    request,
    `/?${new URLSearchParams({ next: `/collections/add/${listingId}` })}`,
  );
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  return { workspaceId: setup.workspace.id, userId: setup.userId };
}

async function release(listingId: string) {
  const found = (await collectionCatalog()).releases.find(
    (candidate) => candidate.collection.id === listingId,
  );
  if (!found) throw new Response("Collection not found", { status: 404 });
  return found;
}

/** Where Braino's own app-filled collections connect, by app. */
const INTEGRATION_PAGES: Record<string, string> = { GitHub: "/integrations/github-app" };

export async function loader({
  request,
  params,
}: { request: Request; params: { listingId: string } }) {
  await owner(request, params.listingId);
  const found = await release(params.listingId);
  const connect = new URL(request.url).searchParams.get("connect");
  return {
    collection: catalogCollection(found.collection, { support: found.listing.support }),
    connect,
    needs: connect ? await collectionAppNeeds(found.collection) : null,
  };
}

export async function action({
  request,
  params,
}: { request: Request; params: { listingId: string } }) {
  const principal = await owner(request, params.listingId);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid request origin", { status: 403 });
  const found = await release(params.listingId);
  const form = await request.formData();
  if (form.get("intent") === "connect") {
    const host = pluginHostConnection();
    const encryptionKey = pluginSecretsKey();
    if (!host || !encryptionKey) return data({ failed: "runtime" as const }, { status: 503 });
    const values = (prefix: string) =>
      Object.fromEntries(
        [...form.entries()].flatMap(([key, value]) =>
          key.startsWith(prefix) && typeof value === "string" && value.trim()
            ? [[key.slice(prefix.length), value.trim()]]
            : [],
        ),
      );
    const collectionId = String(form.get("collectionId") ?? "");
    try {
      await connectCollectionApp(
        withClient,
        principal,
        { collectionId, secrets: values("secret:"), configuration: values("config:") },
        { host, encryptionKey },
      );
    } catch {
      return data({ failed: "connect" as const }, { status: 502 });
    }
    const handle = await withClient(async (client) => {
      const row = await client.query<{ handle: string }>(
        "SELECT handle FROM collections WHERE id = $1",
        [collectionId],
      );
      return row.rows[0]?.handle;
    });
    throw redirect(handle ? `/${handle}` : "/");
  }
  const added = await withClient((client) =>
    addCollection(client, { ...principal, release: found }),
  );
  const { collection } = found;
  if (collection.fillsFrom && collection.template) {
    throw redirect(INTEGRATION_PAGES[collection.fillsFrom.app] ?? "/integrations");
  }
  if (collection.fillsFrom) {
    throw redirect(`/collections/add/${collection.id}?connect=${added.collectionId}`);
  }
  throw redirect(`/${added.handle}`);
}

export default function CollectionListingRoute() {
  const { collection, connect, needs } = useLoaderData<typeof loader>();
  const failed = useActionData<typeof action>()?.failed;
  const t = useT();
  return (
    <PageMain className="space-y-5 py-6">
      <nav
        aria-label={t("Navigation")}
        className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
      >
        <Link to="/">{"Braino"}</Link>
        <span aria-hidden>›</span>
        <Link to="/collections/add">{t("Add a collection")}</Link>
        <span aria-hidden>›</span>
        <span aria-current="page">{collection.name}</span>
      </nav>
      {connect && needs ? (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <h2 className="text-sm font-semibold">
              {t("Connect {app}", { app: collection.app ?? "" })}
            </h2>
            <Form method="post" className="space-y-3">
              <input type="hidden" name="intent" value="connect" />
              <input type="hidden" name="collectionId" value={connect} />
              {[
                ...needs.secrets.map((field) => ({ ...field, prefix: "secret:", secret: true })),
                ...needs.settings.map((field) => ({ ...field, prefix: "config:", secret: false })),
              ].map((field) => (
                <label key={field.prefix + field.name} className="block text-xs">
                  <span className="mb-1 block text-muted-foreground">{field.label}</span>
                  <input
                    name={field.prefix + field.name}
                    type={field.secret ? "password" : "text"}
                    required={field.required}
                    defaultValue={field.defaultValue}
                    autoComplete="off"
                    className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  />
                </label>
              ))}
              {failed ? (
                <p className="text-xs text-destructive">
                  {failed === "runtime"
                    ? t("Plugins can't run on this server yet.")
                    : t("{app} couldn't be connected. Check the key and try again.", {
                        app: collection.app ?? "",
                      })}
                </p>
              ) : null}
              <button
                type="submit"
                className="neu-button bg-primary text-primary-foreground hover:opacity-90 rounded-md px-4 py-2 text-sm font-semibold"
              >
                {t("Connect and import")}
              </button>
            </Form>
          </CardContent>
        </Card>
      ) : null}
      <CollectionPage
        collection={collection}
        action={
          connect ? null : (
            <Form method="post">
              <input type="hidden" name="intent" value="add" />
              <button
                type="submit"
                className="neu-button bg-primary text-primary-foreground hover:opacity-90 rounded-md px-4 py-2 text-sm font-semibold"
              >
                {collection.app
                  ? t("Add and connect {app}", { app: collection.app })
                  : t("Add collection")}
              </button>
            </Form>
          )
        }
      />
    </PageMain>
  );
}
