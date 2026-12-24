import { withClient } from "@braino/db";
import { findAvailableCollectionHandle } from "@braino/host";
import {
  addCollection,
  collectionAppNeeds,
  collectionCatalog,
  connectCollectionApp,
  suggestedCollectionHandle,
} from "@braino/host/marketplace";
import { validateRequestedCollectionHandle } from "@braino/shared";
import { useT } from "@braino/shared/i18n/react";
import {
  Card,
  CardContent,
  CollectionPage,
  CredentialHelp,
  OAuthFields,
  PageMain,
  catalogCollection,
} from "@braino/ui";
import { useState } from "react";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { collectionConnection } from "~/lib/collection-connection";
import {
  HANDLE_FORMAT_HELP,
  HANDLE_INPUT_PATTERN,
  friendlyHandleValidationError,
  handleValidityMessage,
} from "~/lib/handle-format";
import { beginOAuth } from "~/lib/integration-oauth.server";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/**
 * /collections/add/<listing> — one collection before it is added, with Add.
 * A collection an app fills is then connected: Braino's own through their
 * integrations, a marketplace one right here (?connect=<collection id>), with
 * the keys its app's plugin asks for, then the first import.
 *
 * The owner picks its handle and visibility before adding it, as hosted
 * Braino's /new-collection asks (packages/web/app/routes/new-collection.tsx):
 * a taken handle is refused with a free one to use instead.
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
  return {
    workspaceId: setup.workspace.id,
    userId: setup.userId,
    workspaceHandle: setup.workspace.handle,
  };
}

async function release(listingId: string) {
  const found = (await collectionCatalog()).releases.find(
    (candidate) => candidate.collection.id === listingId,
  );
  if (!found) throw new Response("Collection not found", { status: 404 });
  return found;
}

export async function loader({
  request,
  params,
}: { request: Request; params: { listingId: string } }) {
  const { workspaceHandle } = await owner(request, params.listingId);
  const found = await release(params.listingId);
  const connect = new URL(request.url).searchParams.get("connect");
  return {
    collection: catalogCollection(found.collection, found.listing),
    // The handle the form starts with: free, so adding it as offered works.
    suggestedHandle: connect
      ? ""
      : await findAvailableCollectionHandle(
          suggestedCollectionHandle(workspaceHandle, found.collection),
        ),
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
    if (form.has("oauth") && found.collection.fillsFrom)
      return beginOAuth(request, principal, form, {
        kind: "collection",
        id: found.collection.fillsFrom.pluginId,
        collectionId,
        back: "/collections/connect",
      });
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
  const t = await requestTranslator(request);
  const requestedHandle = String(form.get("collection_handle") ?? "")
    .trim()
    .toLowerCase();
  const visibility = form.get("visibility") === "public" ? "public" : "private";
  if (!requestedHandle) {
    return data(
      { error: t("Collection handle is required."), suggestedHandle: null, visibility },
      { status: 400 },
    );
  }
  const handleError = validateRequestedCollectionHandle(requestedHandle);
  if (handleError) {
    return data(
      {
        error: friendlyHandleValidationError(t, handleError, "collection"),
        suggestedHandle: null,
        visibility,
      },
      { status: 400 },
    );
  }
  let added: { collectionId: string; handle: string };
  try {
    added = await withClient((client) =>
      addCollection(client, {
        workspaceId: principal.workspaceId,
        userId: principal.userId,
        release: found,
        requestedHandle,
        visibility,
      }),
    );
  } catch (e) {
    const message = (e as Error).message;
    if (message.includes("already taken")) {
      const suggestion = await findAvailableCollectionHandle(requestedHandle);
      return data(
        {
          error: t('Handle "{handle}" is already taken. Suggested: "{suggestion}".', {
            handle: requestedHandle,
            suggestion,
          }),
          suggestedHandle: suggestion,
          visibility,
        },
        { status: 409 },
      );
    }
    throw e;
  }
  throw redirect(collectionConnection(found.collection, added.collectionId) ?? `/${added.handle}`);
}

export default function CollectionListingRoute() {
  const { collection, connect, needs, suggestedHandle } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const failed = result && "failed" in result ? result.failed : undefined;
  const added = result && "error" in result ? result : undefined;
  const t = useT();
  const [handle, setHandle] = useState(suggestedHandle);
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
              {needs.settings.map((field) => (
                <SetupField key={field.name} field={field} secret={false} />
              ))}
              {needs.secrets.length > 0 ? (
                <OAuthFields id={needs.pluginId}>
                  {needs.secrets.map((field) => (
                    <SetupField key={field.name} field={field} secret />
                  ))}
                  <CredentialHelp provider={needs.pluginId} />
                </OAuthFields>
              ) : null}
              {failed ? (
                <p className="text-xs text-destructive">
                  {failed === "runtime"
                    ? t("Extensions can't run on this server yet.")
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
            <Form method="post" className="space-y-4">
              <input type="hidden" name="intent" value="add" />
              <fieldset className="space-y-2">
                <legend className="text-xs font-semibold uppercase text-muted-foreground">
                  {t("Collection handle")}
                </legend>
                <input
                  type="text"
                  name="collection_handle"
                  required
                  pattern={HANDLE_INPUT_PATTERN}
                  value={handle}
                  onChange={(event) => setHandle(event.target.value.toLowerCase())}
                  onInvalid={(event) => {
                    event.currentTarget.setCustomValidity(
                      handleValidityMessage(t, event.currentTarget.validity, "collection"),
                    );
                  }}
                  onInput={(event) => event.currentTarget.setCustomValidity("")}
                  title={t(HANDLE_FORMAT_HELP)}
                  aria-describedby="add-collection-handle-help"
                  className="w-[60ch] max-w-full rounded-md px-3 py-2 font-mono text-sm text-foreground outline-none focus:border-primary"
                />
                <span
                  id="add-collection-handle-help"
                  className="block text-[11px] text-muted-foreground"
                >
                  {t(HANDLE_FORMAT_HELP)}
                </span>
              </fieldset>
              <fieldset className="space-y-2">
                <legend className="text-xs font-semibold uppercase text-muted-foreground">
                  {t("Visibility")}
                </legend>
                <select
                  name="visibility"
                  defaultValue={added?.visibility ?? "private"}
                  className="rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  <option value="private">{t("Private")}</option>
                  <option value="public">{t("Public")}</option>
                </select>
              </fieldset>
              {added?.error ? (
                <p role="alert" className="text-xs text-destructive">
                  {added.error}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="neu-button bg-primary text-primary-foreground hover:opacity-90 rounded-md px-4 py-2 text-sm font-semibold"
                >
                  {collection.app
                    ? t("Add and connect {app}", { app: collection.app })
                    : t("Add collection")}
                </button>
                {added?.suggestedHandle ? (
                  <button
                    type="button"
                    onClick={() => setHandle(added.suggestedHandle ?? "")}
                    className="neu-button rounded-md px-4 py-2 text-sm"
                  >
                    {t('Use "{handle}" instead', { handle: added.suggestedHandle })}
                  </button>
                ) : null}
              </div>
            </Form>
          )
        }
      />
    </PageMain>
  );
}

function SetupField({
  field,
  secret,
}: {
  field: NonNullable<Awaited<ReturnType<typeof collectionAppNeeds>>>["settings"][number];
  secret: boolean;
}) {
  return (
    <label key={(secret ? "secret:" : "config:") + field.name} className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{field.label}</span>
      <input
        name={(secret ? "secret:" : "config:") + field.name}
        type={secret ? "password" : "text"}
        required={field.required}
        defaultValue={field.defaultValue}
        autoComplete="off"
        className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}
