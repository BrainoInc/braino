import { COLLECTION_NODE_TABLE_SPECS, withClient } from "@braino/db";
import { authenticationRequired, getApiPrincipal, lookupCollection } from "~/lib/api-auth.server";

/**
 * /<collection-handle>/status.json — agent-polled freshness signal.
 *
 * Returns the collection's latest modification time + light counts read straight
 * from Postgres. Ported from hosted Braino (routes/$collectionHandle.status[.]json.tsx),
 * without its GitHub PR-import health, which this instance doesn't track.
 * Signed out answers 401; a collection the caller can't read answers 404, as
 * one that doesn't exist does.
 */
export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { collectionHandle: string };
}) {
  const handle = params.collectionHandle;
  const principal = await getApiPrincipal(request);
  if (!principal) return authenticationRequired();
  const found = await lookupCollection(principal, handle);
  if (found.state !== "ok" || found.collection.handle !== handle) {
    return Response.json({ status: "unknown", collection_handle: handle }, { status: 404 });
  }
  const { collection } = found;
  const { latest, counts } = await readStatusFromPg(collection.id);
  return Response.json(
    {
      status: "ok" as const,
      collection_id: collection.id,
      collection_handle: collection.handle,
      visibility: collection.visibility,
      last_updated_at: latest,
      counts,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

/**
 * Per-table accessor for the status counts. `group` tells consumers
 * whether the table holds notes (domain nodes a collection captures) or
 * policies. Keeping the two apart in the
 * response prevents callers from summing policies into a "node
 * total" — an empty collection with only template policies would
 * otherwise misread as having captured work.
 */
type StatusGroup = "note" | "policy";
// Note types live in the unified `nodes` table (counted by `node_type`);
// policies keep their own table. `nodeType` is set for notes, `table` for
// policies. The plural keys are the public collection names.
const TYPE_MAP: {
  nodeType: string | null;
  table: string | null;
  plural: string;
  group: StatusGroup;
}[] = [
  ...COLLECTION_NODE_TABLE_SPECS.map((spec) => ({
    nodeType: spec.nodeType,
    table: null as string | null,
    // Public plural key (decisions, intents, …, references), derived from the
    // node type since every node lives in the unified `nodes` table.
    plural: `${spec.nodeType}s`,
    group: "note" as const,
  })),
  {
    nodeType: null,
    table: "policies",
    plural: "policies",
    group: "policy",
  },
];

interface StatusCounts {
  notes: Record<string, number>;
  notes_total: number;
  policies: Record<string, number>;
  policies_total: number;
  principals: number;
}

function emptyCounts(): StatusCounts {
  const notes: Record<string, number> = {};
  const policies: Record<string, number> = {};
  for (const { plural, group } of TYPE_MAP) {
    if (group === "note") notes[plural] = 0;
    else policies[plural] = 0;
  }
  return { notes, notes_total: 0, policies, policies_total: 0, principals: 0 };
}

async function readStatusFromPg(
  collectionId: string,
): Promise<{ latest: string | null; counts: StatusCounts }> {
  const counts = emptyCounts();
  let latest: string | null = null;
  try {
    await withClient(async (c) => {
      for (const { nodeType, table, plural, group } of TYPE_MAP) {
        const r =
          group === "note"
            ? await c.query<{ n: string; c: string | null }>(
                "SELECT COUNT(*)::text AS n, MAX(created_at)::text AS c FROM nodes WHERE node_type = $1 AND collection_id = $2",
                [nodeType, collectionId],
              )
            : await c.query<{ n: string; c: string | null }>(
                `SELECT COUNT(*)::text AS n, MAX(created_at)::text AS c FROM ${table} WHERE collection_id = $1`,
                [collectionId],
              );
        const n = Number(r.rows[0]?.n ?? 0);
        if (group === "note") {
          counts.notes[plural] = n;
          counts.notes_total += n;
        } else {
          counts.policies[plural] = n;
          counts.policies_total += n;
        }
        const ts = r.rows[0]?.c ?? null;
        if (ts && (latest === null || ts > latest)) latest = ts;
      }
      const p = await c.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM nodes WHERE node_type = 'principal' AND collection_id = $1",
        [collectionId],
      );
      counts.principals = Number(p.rows[0]?.n ?? 0);
    });
  } catch {
    // emptyCounts() already zero-initialized everything.
  }
  return { latest, counts };
}
