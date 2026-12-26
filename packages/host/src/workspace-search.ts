import type { PoolClient } from "@braino/db";
import {
  resetNodeSearchProjection,
  syncNodeSearchProjection,
} from "@braino/index/qdrant-record-projection";
import { QdrantVectorStore, type RetrievalStore } from "@braino/index/qdrant-vector-store";

export interface WorkspaceSearchResult {
  id: string;
  collection_id: string;
  collection_handle: string;
  node_type: string;
  lifecycle: string;
  title: string;
  excerpt: string;
  locator: string | null;
  categories?: string[];
  updated_at: string;
}

export interface WorkspaceSearchOptions {
  retrievalStore?: RetrievalStore | null;
}

let runtimeStore: { key: string; store: RetrievalStore } | undefined;

function configuredRetrievalStore(): RetrievalStore | null {
  const url = process.env.QDRANT_URL?.trim();
  if (!url) return null;
  const apiKey = process.env.QDRANT_API_KEY?.trim();
  const key = `${url}\n${apiKey ?? ""}`;
  if (runtimeStore?.key !== key) {
    runtimeStore = {
      key,
      store: new QdrantVectorStore({
        url,
        ...(apiKey ? { apiKey } : {}),
        collection: "braino_records",
        dimensions: 1,
        timeoutMs: 3_000,
      }),
    };
  }
  return runtimeStore.store;
}

async function qdrantResults(
  client: PoolClient,
  input: { workspaceId: string; userId: string; query: string },
  limit: number,
  store: RetrievalStore,
): Promise<WorkspaceSearchResult[]> {
  const collectionIds = (
    await client.query<{ id: string }>(
      `SELECT c.id
         FROM collections c
        WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
          AND EXISTS (
            SELECT 1 FROM workspace_users wu
             WHERE wu.workspace_id = c.workspace_id AND wu.user_id = $2
          )
        ORDER BY c.id`,
      [input.workspaceId, input.userId],
    )
  ).rows.map((row) => row.id);
  if (collectionIds.length === 0) return [];

  const collection = await store.ensureCollection?.();
  if (collection?.created) await resetNodeSearchProjection(client);
  await syncNodeSearchProjection(client, store, { batchSize: 256 });
  const hits = await store.rankLexical({
    collectionIds,
    source: "node",
    queryText: input.query,
    limit: limit * 2,
  });
  if (hits.length === 0) return [];

  const rows = (
    await client.query<WorkspaceSearchResult>(
      `SELECT n.id, n.collection_id, c.handle AS collection_handle,
              n.node_type, n.lifecycle,
              coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                       nullif(split_part(n.prose, E'\n', 1), ''), n.id) AS title,
              left(n.prose, 360) AS excerpt,
              n.locator, n.updated_at::text
         FROM nodes n
         JOIN collections c ON c.id = n.collection_id AND c.deleted_at IS NULL
        WHERE n.collection_id = ANY($1::text[])
          AND n.id = ANY($2::text[])
          AND c.workspace_id = $3
          AND EXISTS (
            SELECT 1 FROM workspace_users wu
             WHERE wu.workspace_id = c.workspace_id AND wu.user_id = $4
          )`,
      [collectionIds, hits.map((hit) => hit.entity_id), input.workspaceId, input.userId],
    )
  ).rows;
  const byKey = new Map(rows.map((row) => [`${row.collection_id}\n${row.id}`, row]));
  return hits
    .map((hit) => byKey.get(`${hit.collection_id}\n${hit.entity_id}`))
    .filter((row): row is WorkspaceSearchResult => row !== undefined);
}

// Both the list and search match a whole label, including secondary categories.
// Labels keep the casing the author used. Older records may have no array.
export function decisionCategoryFilter(parameter: number, alias: "n" | "t" | "" = "") {
  const labels = `${alias ? `${alias}.` : ""}extra->'categories'`;
  return `EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(${labels}) = 'array' THEN ${labels} END
    ) AS category(label)
    WHERE lower(category.label) = lower($${parameter}::text)
  )`;
}

// A category request stands on its own, including in a conversation where
// earlier questions would otherwise become part of the search text.
export function decisionCategoryQuery(query: string) {
  if (/^category:/i.test(query))
    return { label: query.slice("category:".length).trim(), explicit: true };
  const phrase =
    /^(?:(?:show(?: me)?|list|find|get|what are)\s+)?(?:all\s+)?(?:(?:the|our|my)\s+)?(.+?)\s+decisions[?.]?$/i.exec(
      query,
    );
  return phrase ? { label: phrase[1].trim(), explicit: false } : null;
}

type DecisionHit = WorkspaceSearchResult & { categories: string[]; created_at: string };
type DecisionScope = { workspaceId: string; userId: string } | { collectionId: string };

/**
 * Search in a member's workspace or a collection the caller already authorized.
 * Explicit category queries never fall back to prose. A bare label is shorthand
 * only inside Decisions, so a workspace search for "product" stays full-text.
 */
export async function searchDecisionCategory(
  client: PoolClient,
  scope: DecisionScope,
  query: string,
  options: { limit?: number; lifecycle?: string[] | null; nodeType?: string[] | null } = {},
): Promise<DecisionHit[] | null> {
  const category = decisionCategoryQuery(query);
  const collection = "collectionId" in scope;
  if (!category && !collection) return null;
  const label = category?.label ?? query;
  if (!label) return [];
  const lifecycle =
    options.lifecycle === undefined ? ["active", "queued", "drafting"] : options.lifecycle;
  const { rows } = await client.query<DecisionHit>(
    `SELECT n.id, n.collection_id, c.handle AS collection_handle, n.node_type, n.lifecycle,
          coalesce(nullif(n.extra->>'title', ''), nullif(split_part(n.prose, E'\n', 1), ''), n.id) AS title,
          left(n.prose,360) AS excerpt, n.extra->'categories' AS categories,
          n.locator, n.created_at::text, n.updated_at::text
   FROM nodes n JOIN collections c ON c.id=n.collection_id AND c.deleted_at IS NULL
   WHERE ${
     collection
       ? "n.collection_id=$1"
       : `c.workspace_id=$1 AND EXISTS (
     SELECT 1 FROM workspace_users wu WHERE wu.workspace_id=c.workspace_id AND wu.user_id=$5
   )`
   }
     AND n.node_type='decision' AND ${decisionCategoryFilter(2, "n")}
     AND ($3::text[] IS NULL OR n.lifecycle=ANY($3::text[]))
   ORDER BY n.updated_at DESC,n.id
   LIMIT $4`,
    [
      collection ? scope.collectionId : scope.workspaceId,
      label,
      lifecycle,
      options.limit ?? null,
      ...(collection ? [] : [scope.userId]),
    ],
  );
  if (!category?.explicit && !rows.length) return null;
  return options.nodeType && !options.nodeType.includes("decision") ? [] : rows;
}

export async function searchWorkspaceRecords(
  client: PoolClient,
  input: { workspaceId: string; userId: string; query: string; limit?: number },
  options: WorkspaceSearchOptions = {},
): Promise<WorkspaceSearchResult[]> {
  const query = input.query.trim();
  if (!query) return [];
  const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 30)));
  const decisions = await searchDecisionCategory(client, input, query, { limit });
  if (decisions !== null) return decisions;
  const found = await client.query<WorkspaceSearchResult>(
    `WITH search AS (
       SELECT websearch_to_tsquery('simple', $3) AS terms, lower($3) AS exact
     ), candidates AS (
       SELECT n.id, n.collection_id, c.handle AS collection_handle,
              n.node_type, n.lifecycle,
              coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                       nullif(split_part(n.prose, E'\n', 1), ''), n.id) AS title,
              left(n.prose, 360) AS excerpt,
              n.locator,
              n.updated_at,
              CASE
                WHEN lower(n.id) = search.exact THEN 10000
                WHEN lower(coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                                    nullif(split_part(n.prose, E'\n', 1), ''), n.id)) = search.exact
                  THEN 9000
                WHEN lower(coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                                    nullif(split_part(n.prose, E'\n', 1), ''), n.id)) LIKE search.exact || '%'
                  THEN 8000
                ELSE ts_rank_cd(
                  to_tsvector('simple', concat_ws(' ', n.id, n.prose, n.locator,
                    n.extra->>'title', n.extra->>'name')),
                  search.terms
                )
              END AS relevance
         FROM nodes n
         JOIN collections c ON c.id = n.collection_id AND c.deleted_at IS NULL
         JOIN search ON true
        WHERE c.workspace_id = $1
          AND EXISTS (
            SELECT 1 FROM workspace_users wu
             WHERE wu.workspace_id = c.workspace_id AND wu.user_id = $2
          )
          AND (
            lower(n.id) = search.exact
            OR lower(coalesce(nullif(n.extra->>'title', ''), nullif(n.extra->>'name', ''),
                              nullif(split_part(n.prose, E'\n', 1), ''), n.id)) = search.exact
            OR to_tsvector('simple', concat_ws(' ', n.id, n.prose, n.locator,
                 n.extra->>'title', n.extra->>'name')) @@ search.terms
          )
     )
     SELECT id, collection_id, collection_handle, node_type, lifecycle, title, excerpt,
            locator, updated_at::text
       FROM candidates
      ORDER BY relevance DESC, updated_at DESC, id
      LIMIT $4`,
    [input.workspaceId, input.userId, query, limit],
  );
  const store =
    options.retrievalStore === undefined ? configuredRetrievalStore() : options.retrievalStore;
  if (!store) return found.rows;

  try {
    const projected = await qdrantResults(
      client,
      { workspaceId: input.workspaceId, userId: input.userId, query },
      limit,
      store,
    );
    const exact = query.toLowerCase();
    const exactPostgres = found.rows.filter(
      (row) => row.id.toLowerCase() === exact || row.title.toLowerCase() === exact,
    );
    const merged = [...exactPostgres, ...projected, ...found.rows];
    return [...new Map(merged.map((row) => [row.id, row])).values()].slice(0, limit);
  } catch (error) {
    console.warn(
      "Qdrant search projection is unavailable; using PostgreSQL search.",
      error instanceof Error ? error.message : String(error),
    );
    return found.rows;
  }
}
