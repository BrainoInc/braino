import type { PoolClient } from "@braino/db";
import type { ClientScope } from "./client-scope.js";
import { marketplaceCatalog } from "./marketplace-catalog.js";

interface PluginTotals {
  pluginId: string;
  installs: number;
  ratingCount: number;
  starTotal: number;
}

export function localPluginTotals(client: PoolClient, ids: readonly string[]) {
  return client
    .query<PluginTotals>(
      `SELECT p.id AS "pluginId", count(i.id)::float8 AS installs,
            count(i.workspace_rating)::float8 AS "ratingCount",
            coalesce(sum(i.workspace_rating), 0)::float8 AS "starTotal"
       FROM (SELECT DISTINCT unnest($1::text[]) AS id) p
       LEFT JOIN plugin_installations i ON i.manifest->>'id' = p.id
      GROUP BY p.id ORDER BY p.id`,
      [ids],
    )
    .then((result) => result.rows);
}

/** Only aggregate values for published plugin IDs leave a participating deployment. */
export async function marketplaceStatisticsReport(withClient: ClientScope) {
  const ids = (await marketplaceCatalog()).map((release) => release.manifest.id);
  return withClient(async (client) => {
    const source = await client.query<{ id: string }>(
      "SELECT id FROM marketplace_statistics_source WHERE singleton",
    );
    if (!source.rows[0]) throw new Error("Missing marketplace statistics source.");
    return { source: source.rows[0].id, plugins: await localPluginTotals(client, ids) };
  });
}

function validTotals(row: PluginTotals) {
  return (
    row &&
    typeof row.pluginId === "string" &&
    [row.installs, row.ratingCount, row.starTotal].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    row.ratingCount <= row.installs &&
    row.starTotal >= row.ratingCount &&
    row.starTotal <= 5 * row.ratingCount
  );
}

export async function marketplaceStatistics(withClient: ClientScope, ids: string[]) {
  const registry = process.env.BRAINO_MARKETPLACE_STATISTICS_URL?.trim();
  const scope = registry ? ("marketplace" as const) : ("deployment" as const);
  const totals = new Map<string, PluginTotals>();
  if (ids.length) {
    try {
      if (!registry) {
        for (const row of await withClient((c) => localPluginTotals(c, ids)))
          totals.set(row.pluginId, row);
      } else {
        const response = await fetch(registry, {
          redirect: "error",
          signal: AbortSignal.timeout(6000),
        });
        if (!response.ok) throw new Error("Statistics unavailable");
        const payload = (await response.json()) as { plugins: PluginTotals[] };
        if (!Array.isArray(payload.plugins) || !payload.plugins.every(validTotals))
          throw new Error("Invalid statistics");
        for (const row of payload.plugins) totals.set(row.pluginId, row);
      }
    } catch {
      // Keep the release directory available when its statistics source is offline.
    }
  }
  return (id: string) => {
    const row = totals.get(id);
    return row
      ? {
          scope,
          installs: row.installs,
          ratingCount: row.ratingCount,
          average: row.ratingCount ? row.starTotal / row.ratingCount : null,
        }
      : null;
  };
}
