import { withClient } from "@braino/db";
import { ChangesetError, applyChangeset, decisionCategoryFilter } from "@braino/host";
import { CAPTURE_SCHEMAS } from "@braino/shared";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { useState } from "react";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { getCollectionForOwner, getCollectionForUser } from "~/lib/collection-access.server.js";
import { getCurrentUser } from "~/lib/current-user.server.js";
import { requestTranslator } from "~/locales/catalog";

interface CollectionNode {
  id: string;
  node_type: string;
  title: string;
  categories: string[] | null;
  lifecycle: string;
  updated_at: string;
}

export async function loader({
  request,
  params,
}: { request: Request; params: { collectionHandle?: string } }) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const collection = await getCollectionForUser(params.collectionHandle ?? "", user.id);
  if (!collection) throw new Response("Collection not found", { status: 404 });
  if (collection.template_handle === "codebase") {
    throw redirect(`/${collection.handle}/code`);
  }
  const canManage = Boolean(await getCollectionForOwner(collection.handle, user.id));
  const decisions = collection.template_handle === "decisions";
  const category = decisions ? new URL(request.url).searchParams.get("category") || null : null;
  const data = await withClient(async (client) => {
    // List the categories across the whole log before taking its 100 most recent records.
    const categories = decisions
      ? (
          await client.query<{ label: string }>(
            `SELECT DISTINCT jsonb_array_elements_text(extra->'categories') AS label FROM nodes
       WHERE collection_id=$1 AND node_type='decision' AND jsonb_typeof(extra->'categories')='array'
       ORDER BY label`,
            [collection.id],
          )
        ).rows.map((r) => r.label)
      : [];
    const nodes = await client.query<CollectionNode>(
      `SELECT id, node_type,
              coalesce(nullif(extra->>'title', ''), nullif(extra->>'name', ''),
                       nullif(split_part(prose, E'\n', 1), ''), id) AS title,
              CASE WHEN node_type='decision' AND jsonb_typeof(extra->'categories')='array'
                THEN extra->'categories' END AS categories,
              lifecycle, updated_at::text
         FROM nodes
        WHERE collection_id = $1
          AND ($2::text IS NULL OR (node_type='decision' AND ${decisionCategoryFilter(2)}))
        ORDER BY updated_at DESC
        LIMIT 100`,
      [collection.id, category],
    );
    return {
      collection,
      canManage,
      categories,
      category,
      nodes: nodes.rows,
      nodeTypes: Object.values(CAPTURE_SCHEMAS).map((schema) => ({
        value: schema.nodeType,
        label: schema.label,
      })),
    };
  });
  return data;
}

function formText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { collectionHandle?: string };
}) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const t = await requestTranslator(request);
  const form = await request.formData();
  if (formText(form, "intent") !== "create") {
    return Response.json({ error: t("Unknown action.") }, { status: 400 });
  }
  let extra: Record<string, unknown> = {};
  const details = formText(form, "details");
  if (details) {
    try {
      const parsed = JSON.parse(details) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return Response.json({ error: t("Details must be a JSON object.") }, { status: 400 });
      }
      extra = parsed as Record<string, unknown>;
    } catch {
      return Response.json({ error: t("Details must be valid JSON.") }, { status: 400 });
    }
  }
  const labels = formText(form, "categories");
  if (formText(form, "node_type") === "decision" && labels) {
    extra.categories = labels
      .split(/[,،，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  try {
    const result = await withClient((client) =>
      applyChangeset(client, {
        collectionHandle: params.collectionHandle ?? "",
        actorId: user.id,
        source: "ui",
        reason: "Created from the collection page",
        metadata: { route: "collection" },
        operations: [
          {
            op: "create",
            node_type: formText(form, "node_type"),
            body: {
              prose: formText(form, "prose"),
              ...(formText(form, "lifecycle") ? { lifecycle: formText(form, "lifecycle") } : {}),
              extra,
            },
          },
        ],
      }),
    );
    return redirect(`/${params.collectionHandle}?created=${result.results[0]?.id ?? ""}`);
  } catch (error) {
    if (error instanceof ChangesetError) {
      return Response.json({ error: t(error.message) }, { status: error.status });
    }
    throw error;
  }
}

export default function CollectionPage() {
  const data = useLoaderData() as Awaited<ReturnType<typeof loader>>;
  const actionData = useActionData() as { error?: string } | undefined;
  const t = useT();
  const decisions = data.collection.template_handle === "decisions";
  const [type, setType] = useState(decisions ? "decision" : data.nodeTypes[0]?.value);
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={
          <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Link to="/" className="hover:underline">
              {"Braino"}
            </Link>
            <span aria-hidden>›</span>
            <span>{t("Collection")}</span>
          </nav>
        }
        title={data.collection.handle}
        actions={
          data.canManage ? (
            <Link
              to={`/${data.collection.handle}/settings`}
              className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold"
            >
              {t("Settings")}
            </Link>
          ) : null
        }
      >
        <p className="max-w-3xl text-sm text-muted-foreground">{data.collection.goal}</p>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle>{t("New record")}</CardTitle>
          <CardDescription>
            {t(
              "Capture a record here or use the collection changeset API. Both paths keep the same immutable history and audit trail.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="space-y-4">
            <input type="hidden" name="intent" value="create" />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs">
                <span className="mb-1 block text-muted-foreground">{t("Record type")}</span>
                <select
                  name="node_type"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="w-full rounded-md px-3 py-2 text-sm"
                >
                  {data.nodeTypes.map((nodeType) => (
                    <option key={nodeType.value} value={nodeType.value}>
                      {t(nodeType.label)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs">
                <span className="mb-1 block text-muted-foreground">{t("Lifecycle")}</span>
                <select name="lifecycle" className="w-full rounded-md px-3 py-2 text-sm">
                  <option value="">{t("Collection default")}</option>
                  <option value="drafting">{t("Drafting")}</option>
                  <option value="queued">{t("Queued")}</option>
                  <option value="active">{t("Active")}</option>
                  <option value="retired">{t("Retired")}</option>
                </select>
              </label>
            </div>
            {decisions && type === "decision" ? (
              <label className="block text-xs">
                <span className="mb-1 block text-muted-foreground">
                  {t("Categories (separate with commas)")}
                </span>
                <input
                  className="w-full rounded-md px-3 py-2 text-sm"
                  name="categories"
                  required
                  defaultValue={data.category ?? ""}
                />
              </label>
            ) : null}
            <label className="block text-xs">
              <span className="mb-1 block text-muted-foreground">{t("Prose")}</span>
              <textarea
                name="prose"
                required
                rows={5}
                placeholder={t("First line: a clear label. Continue with the full context.")}
                className="w-full rounded-md px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block text-muted-foreground">
                {t("Details (optional JSON)")}
              </span>
              <textarea
                name="details"
                rows={3}
                placeholder={`{ "question": ${JSON.stringify(t("What is being decided?"))} }`}
                className="w-full rounded-md px-3 py-2 font-mono text-xs"
              />
            </label>
            {actionData?.error ? (
              <p role="alert" className="text-xs text-destructive">
                {actionData.error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                {t("Capture record")}
              </button>
              <Link
                to={`/${data.collection.handle}/api/authoring-contract.json`}
                className="font-mono text-[11px] hover:underline"
              >
                {t("Authoring contract")}
              </Link>
            </div>
          </Form>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-4">
          <h2 className="text-sm font-semibold">{t("Recent records")}</h2>
          {data.categories.length || data.category ? (
            <nav aria-label={t("Category")} className="mt-3 flex flex-wrap gap-2">
              {[null, ...data.categories].map((label) => (
                <Link
                  key={label ?? ""}
                  to={label ? `?category=${encodeURIComponent(label)}` : "?"}
                  aria-current={label === data.category ? "page" : undefined}
                  className="neu-button rounded-md px-3 py-1.5 text-xs aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
                >
                  {label ?? t("All")}
                </Link>
              ))}
            </nav>
          ) : null}
          {data.nodes.length ? (
            <ul className="mt-3 divide-y divide-border">
              {data.nodes.map((node) => (
                <li className="py-3 first:pt-0 last:pb-0" key={node.id}>
                  <Link
                    to={`/${data.collection.handle}/${node.id}`}
                    className="text-sm font-semibold"
                  >
                    {node.title}
                  </Link>
                  {decisions && node.categories?.length ? (
                    <p className="mt-1 text-xs text-primary">{node.categories.join(" · ")}</p>
                  ) : null}
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {node.node_type} · {node.lifecycle}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-xs italic text-muted-foreground">
              {data.category
                ? t("No matching decisions.")
                : t("This collection has no records yet.")}
            </p>
          )}
        </CardContent>
      </Card>
    </PageMain>
  );
}
