import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "./fresh-db.js";

let db: PGlite;
const sql = () =>
  readFile(
    new URL("../../migrations/036_backfill_decision_categories.sql", import.meta.url),
    "utf8",
  );

beforeEach(async () => {
  db = await freshDb();
  await db.exec(`
    INSERT INTO workspaces (id, handle, name) VALUES ('workspace_old', 'old', 'Old');
    INSERT INTO collections (id, handle, owner_id, workspace_id, data) VALUES
      ('c_product', 'old-product', 'workspace_old', 'workspace_old', '{"template_handle":"product-decisions"}'),
      ('c_design', 'old-design', 'workspace_old', 'workspace_old', '{"template_handle":"design-decisions"}'),
      ('c_arch', 'old-arch', 'workspace_old', 'workspace_old', '{"template_handle":"architectural-decisions"}'),
      ('c_security', 'old-security', 'workspace_old', 'workspace_old', '{"template_handle":"security-decisions"}'),
      ('c_new', 'old-decisions', 'workspace_old', 'workspace_old', '{"template_handle":"decisions"}'),
      ('c_chats', 'old-chats', 'workspace_old', 'workspace_old', '{"template_handle":"agents-chats"}');
    INSERT INTO nodes (id, collection_id, node_type, prose, extra, updated_at) VALUES
      ('decision_product', 'c_product', 'decision', 'Charge per query', '{"question":"How to charge?"}', '2026-10-01T00:00:00Z'),
      ('decision_design', 'c_design', 'decision', 'Two page widths', '{}', '2026-10-02T00:00:00Z'),
      ('decision_arch', 'c_arch', 'decision', 'One database', '{}', '2026-10-03T00:00:00Z'),
      ('decision_security', 'c_security', 'decision', 'Seal secrets', '{}', '2026-10-04T00:00:00Z'),
      ('decision_tagged', 'c_product', 'decision', 'Already tagged', '{"categories":["Pricing"]}', '2026-10-05T00:00:00Z'),
      ('decision_untagged', 'c_new', 'decision', 'In the new log', '{}', '2026-10-06T00:00:00Z'),
      ('rule_product', 'c_product', 'rule', 'A rule', '{}', '2026-10-07T00:00:00Z'),
      ('decision_elsewhere', 'c_chats', 'decision', 'Outside any decision log', '{}', '2026-10-08T00:00:00Z');
  `);
});

async function categories() {
  const { rows } = await db.query<{ id: string; categories: string[] | null }>(
    "SELECT id, extra->'categories' AS categories FROM nodes ORDER BY id",
  );
  return Object.fromEntries(rows.map((row) => [row.id, row.categories]));
}

describe("decision category backfill", () => {
  it("gives each decision in an older log that log's category and touches nothing else", async () => {
    await db.exec(await sql());
    expect(await categories()).toEqual({
      decision_arch: ["Architectural"],
      decision_design: ["Design"],
      decision_elsewhere: null,
      decision_product: ["Product"],
      decision_security: ["Security"],
      decision_tagged: ["Pricing"],
      decision_untagged: null,
      rule_product: null,
    });
    const kept = await db.query<{ question: string; updated: string }>(
      "SELECT extra->>'question' AS question, updated_at::date::text AS updated FROM nodes WHERE id='decision_product'",
    );
    // The rest of the record and its place in recent activity stay as they were.
    expect(kept.rows[0]).toEqual({ question: "How to charge?", updated: "2026-10-01" });
  });

  it("changes nothing when it runs again", async () => {
    await db.exec(await sql());
    const once = await categories();
    await db.exec(await sql());
    expect(await categories()).toEqual(once);
  });
});
