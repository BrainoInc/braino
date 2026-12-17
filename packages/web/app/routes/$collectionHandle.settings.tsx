import { renameCollectionHandle, softDeleteCollection, updateCollectionMeta } from "@braino/host";
import { validateRequestedCollectionHandle } from "@braino/shared";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageMain } from "@braino/ui";
// /<collection-handle>/settings — owner-only collection settings page. Updates collection
// metadata or performs high-risk actions such as renaming/deleting the collection.
//
// Delete: two-step confirmation — type the handle to activate the delete
// button. Soft-delete: the action stamps `collections.deleted_at`, so the
// collection vanishes from every surface immediately while its rows are
// retained for a 30-day grace window; the scheduler's purge
// (runtime/scheduler.mjs, purgeExpiredDeletedCollections) then hard-deletes it
// for good via ON DELETE CASCADE.
//
// Ported from hosted Braino: packages/web/app/routes/$collectionHandle.settings.tsx.
// Open Braino serves one workspace, so there is no "Change workspace"; it has no
// perspectives, policies page or README badge yet, so those cards are left out.
import { Form, Link, redirect, useSearchParams } from "react-router";
import { getCollectionForOwner, getCollectionForUser } from "~/lib/collection-access.server";
import { getCurrentUser } from "~/lib/current-user.server";
import {
  HANDLE_FORMAT_HELP,
  HANDLE_INPUT_PATTERN,
  friendlyHandleValidationError,
  handleValidityMessage,
} from "~/lib/handle-format";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

type Args = { request: Request; params: { collectionHandle?: string } };

/** The collection and the signed-in person, when they own it (or its workspace). */
async function loadForOwner(request: Request, params: Args["params"]) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const handle = params.collectionHandle ?? "";
  const collection = await getCollectionForOwner(handle, user.id);
  if (!collection) {
    // A member who can read it but doesn't own it is told so; anyone else
    // learns nothing about it.
    if (await getCollectionForUser(handle, user.id)) {
      throw new Response("Owner access required", { status: 403 });
    }
    throw new Response("Collection not found", { status: 404 });
  }
  return { user, collection };
}

export async function loader({ request, params }: Args) {
  const { collection } = await loadForOwner(request, params);
  return {
    handle: collection.handle,
    collectionId: collection.id,
    visibility: collection.visibility,
    goal: collection.goal,
    template: collection.template_handle,
  };
}

export async function action({ request, params }: Args) {
  const { collection } = await loadForOwner(request, params);
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    throw new Response("Invalid request origin", { status: 403 });
  }
  const handle = collection.handle;
  const t = await requestTranslator(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");

  // ── Delete ────────────────────────────────────────────────────────
  if (intent === "delete") {
    const confirmHandle = String(
      form.get("confirm_handle") ?? form.get("confirm_slug") ?? "",
    ).trim();
    if (confirmHandle !== handle) {
      return {
        error: t('To confirm, type the collection handle exactly: "{handle}".', { handle }),
      };
    }
    try {
      await softDeleteCollection({ collectionId: collection.id, handle });
    } catch (e) {
      return { error: t("Failed to delete: {error}", { error: t((e as Error).message) }) };
    }
    // Land on the home page, which lists the remaining collections.
    return redirect("/");
  }

  // ── Visibility ───────────────────────────────────────────────────
  if (intent === "update-visibility") {
    const visibility = String(form.get("visibility") ?? "") as "private" | "public";
    if (visibility !== "private" && visibility !== "public") {
      return { error: t("Visibility must be private or public.") };
    }
    try {
      await updateCollectionMeta({ handle, visibility });
    } catch (e) {
      return { error: t((e as Error).message) };
    }
    return redirect(`/${handle}/settings`);
  }

  // ── Goal ─────────────────────────────────────────────────────────
  if (intent === "update-goal") {
    const goal = String(form.get("goal") ?? "");
    try {
      await updateCollectionMeta({ handle, goal });
    } catch (e) {
      return { error: t((e as Error).message) };
    }
    return redirect(`/${handle}/settings`);
  }

  // ── Rename handle (danger zone) ──────────────────────────────────
  if (intent === "rename-handle") {
    const newHandle = String(form.get("collection_handle") ?? "")
      .trim()
      .toLowerCase();

    if (!newHandle) return { error: t("Handle is required.") };
    const handleError = validateRequestedCollectionHandle(newHandle);
    if (handleError) {
      return { error: friendlyHandleValidationError(t, handleError, "collection") };
    }
    if (newHandle === handle) return redirect(`/${handle}`);

    try {
      await renameCollectionHandle({ oldHandle: handle, newHandle });
    } catch (e) {
      const message = (e as Error).message;
      if (/already exists/.test(message)) {
        return {
          error: t('Collection handle "{handle}" is already taken.', { handle: newHandle }),
        };
      }
      return { error: t(message) };
    }
    return redirect(`/${newHandle}`);
  }

  return { error: t("Unknown intent: {intent}", { intent }) };
}

export function meta({
  params,
  matches,
}: {
  params: { collectionHandle?: string };
  matches: Parameters<typeof metaTranslator>[0];
}) {
  const t = metaTranslator(matches);
  return [{ title: `${t("Settings")} · ${params.collectionHandle ?? ""} · Braino` }];
}

export default function CollectionSettings({
  loaderData,
  actionData,
}: {
  loaderData: Awaited<ReturnType<typeof loader>>;
  actionData?: { error?: string } | undefined;
}) {
  const { handle, visibility, goal, collectionId, template } = loaderData;
  const t = useT();
  const [searchParams] = useSearchParams();
  const isConfirmingDelete = searchParams.get("confirm") === "delete";

  return (
    <PageMain className="py-6 space-y-5">
      <nav
        aria-label={t("Navigation")}
        className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
      >
        <Link to="/">{"Braino"}</Link>
        <span aria-hidden>›</span>
        <Link to={`/${handle}`}>{handle}</Link>
        <span aria-hidden>›</span>
        <span aria-current="page">{t("Settings")}</span>
      </nav>
      {actionData?.error ? (
        <div
          role="alert"
          className="neu-surface rounded-md bg-destructive/5 px-4 py-3 text-xs text-destructive"
        >
          {actionData.error}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Collection ID")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1">
          <div className="text-[11px] text-muted-foreground">
            <span className="font-mono">{collectionId}</span>
          </div>
          {template ? (
            <div className="text-[11px] text-muted-foreground">
              {t.rich("Made from the <code>{template}</code> template.", {
                template,
                code: (children) => <span className="font-mono">{children}</span>,
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Collection's goal")}</CardTitle>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="update-goal" />
            <textarea
              name="goal"
              rows={3}
              defaultValue={goal}
              placeholder={t(
                "What is this collection for? Agents read this first when they bootstrap.",
              )}
              className="w-full rounded-md px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
            />
            <button
              type="submit"
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
            >
              {t("Save goal")}
            </button>
          </Form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("Visibility")}</CardTitle>
          <CardDescription>
            {t("Control whether this collection can be viewed by anyone with the URL.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="update-visibility" />
            <fieldset className="block text-xs">
              <legend className="sr-only">{t("Visibility")}</legend>
              <div className="space-y-1.5">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="visibility"
                    value="private"
                    defaultChecked={visibility !== "public"}
                    className="mt-0.5"
                  />
                  <span>{t("Private — only owner / workspace members can view")}</span>
                </label>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="visibility"
                    value="public"
                    defaultChecked={visibility === "public"}
                    className="mt-0.5"
                  />
                  <span>{t("Public — anyone with the URL can view")}</span>
                </label>
              </div>
            </fieldset>
            <button
              type="submit"
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
            >
              {t("Save visibility")}
            </button>
          </Form>
        </CardContent>
      </Card>

      <section className="space-y-1 pt-2">
        <h1 className="text-base font-semibold text-destructive">{t("Danger zone")}</h1>
        <p className="text-xs text-muted-foreground">
          {t(
            "These changes can update every collection URL, alter who has access, or permanently remove this collection.",
          )}
        </p>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="text-base text-destructive">{t("Rename handle")}</CardTitle>
          <CardDescription>
            {t("Renaming takes effect immediately and updates every URL for this collection.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="rename-handle" />
            <label className="block text-xs">
              <span className="mb-1 block font-semibold text-foreground">{t("Handle *")}</span>
              <input
                name="collection_handle"
                required
                pattern={HANDLE_INPUT_PATTERN}
                defaultValue={handle}
                title={t(HANDLE_FORMAT_HELP)}
                aria-describedby="collection-handle-help"
                onInvalid={(event) => {
                  event.currentTarget.setCustomValidity(
                    handleValidityMessage(t, event.currentTarget.validity, "collection"),
                  );
                }}
                onInput={(event) => event.currentTarget.setCustomValidity("")}
                className="w-full rounded-md px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-destructive"
              />
              <span
                id="collection-handle-help"
                className="mt-1 block text-[11px] text-muted-foreground"
              >
                {t(HANDLE_FORMAT_HELP)}
              </span>
            </label>
            <button
              type="submit"
              className="neu-button rounded-md px-4 py-2 text-xs font-semibold text-destructive"
            >
              {t("Rename handle")}
            </button>
          </Form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base text-destructive">{t("Delete collection")}</CardTitle>
          <CardDescription>
            {t(
              "Deleting hides this collection everywhere right away. It is kept for 30 days in case you need it back, then erased for good — along with every entity and edge inside it.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!isConfirmingDelete ? (
            <Link
              to={`/${handle}/settings?confirm=delete`}
              preventScrollReset
              className="inline-block neu-button rounded-md px-3 py-1.5 text-xs font-semibold text-destructive"
            >
              {t("Delete this collection...")}
            </Link>
          ) : (
            <Form method="post" className="space-y-3">
              <input type="hidden" name="intent" value="delete" />
              <p className="text-xs">
                {t.rich(
                  "Type the collection handle <code>{handle}</code> to confirm. This hides the collection everywhere immediately. It is kept for 30 days, then permanently deleted along with every entity and edge inside it.",
                  {
                    handle,
                    code: (children) => <span className="font-mono font-semibold">{children}</span>,
                  },
                )}
              </p>
              <input
                name="confirm_handle"
                required
                autoComplete="off"
                placeholder={handle}
                className="w-full rounded-md px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-destructive"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="rounded-md bg-destructive px-4 py-2 text-xs font-semibold text-destructive-foreground hover:opacity-90"
                >
                  {t("Delete collection")}
                </button>
                <Link to={`/${handle}/settings`} preventScrollReset className="text-xs">
                  {t("Cancel")}
                </Link>
              </div>
            </Form>
          )}
        </CardContent>
      </Card>
    </PageMain>
  );
}
