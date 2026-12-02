import type { PoolClient } from "@braino/db";
import { expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { addCollection, listingRecordMap } from "../collection-adding.js";
import { BUILT_IN_COLLECTIONS, collectionReleases } from "../collection-catalog.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

const [roadmap] = collectionReleases([
  {
    id: "kestrel.linear-roadmap",
    name: "Roadmap",
    description: "Projects and their issues, with status and owners.",
    publisher: "Kestrel",
    records: [
      { name: "Project", nodeType: "intent", kind: "project", description: "A goal with a date." },
      { name: "Issue", nodeType: "action", kind: "issue", description: "Work toward it." },
    ],
    policies: ["Record why a project's target date moves."],
    fillsFrom: {
      app: "Linear",
      pluginId: "kestrel.linear-source",
      map: { project: "Project", issue: "Issue" },
    },
    listing: {
      support: "community",
      categories: ["Project Management"],
      sourceUrl: "https://github.com/kestrel/roadmap",
      documentationUrl: "https://github.com/kestrel/roadmap#readme",
    },
  },
]);

async function workspace() {
  const db = await freshDb();
  const client = db as unknown as PoolClient;
  const first = await initializeSingleWorkspace(client, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Owner",
    ownerPasswordHash: "hash",
  });
  return { db, client, owner: { workspaceId: first.workspace.id, userId: first.owner.id } };
}

it("makes a marketplace collection from its listing: its records and policies become the collection's", async () => {
  const { db, client, owner } = await workspace();
  if (!roadmap) throw new Error("fixture");
  const added = await addCollection(client, { ...owner, release: roadmap });
  expect(added.handle).toBe("acme-roadmap");

  const collection = (
    await db.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM collections WHERE id = $1",
      [added.collectionId],
    )
  ).rows[0];
  expect(collection?.data).toMatchObject({
    template_handle: "kestrel.linear-roadmap",
    listing_id: "kestrel.linear-roadmap",
  });
  const policies = (
    await db.query<{ kind: string; predicate: Record<string, unknown> }>(
      "SELECT kind, data->'predicate' AS predicate FROM policies WHERE collection_id = $1 ORDER BY kind",
      [added.collectionId],
    )
  ).rows;
  expect(policies).toEqual([
    {
      kind: "deterministic",
      predicate: { sub_kind: "requires_node_type", node_types: ["intent", "action"] },
    },
    {
      kind: "suggestion",
      predicate: { agent_instruction: "Record why a project's target date moves." },
    },
  ]);

  // A second one gets the next free handle.
  expect((await addCollection(client, { ...owner, release: roadmap })).handle).toBe(
    "acme-roadmap-2",
  );
});

it("makes one of Braino's own collections from its code template", async () => {
  const { db, client, owner } = await workspace();
  const ideas = BUILT_IN_COLLECTIONS.find((release) => release.collection.id === "braino.ideas");
  if (!ideas) throw new Error("fixture");
  const added = await addCollection(client, { ...owner, release: ideas });
  const data = (
    await db.query<{ data: Record<string, unknown> }>(
      "SELECT data FROM collections WHERE id = $1",
      [added.collectionId],
    )
  ).rows[0]?.data;
  expect(data).toMatchObject({ template_handle: "ideas", listing_id: "braino.ideas" });
});

it("refuses someone who isn't in the workspace", async () => {
  const { client, owner } = await workspace();
  if (!roadmap) throw new Error("fixture");
  await expect(
    addCollection(client, { ...owner, userId: "user_stranger", release: roadmap }),
  ).rejects.toThrow(/member/i);
});

it("turns a listing's map into what imports store each record type as", () => {
  if (!roadmap) throw new Error("fixture");
  expect(listingRecordMap(roadmap.collection)).toEqual({
    project: { nodeType: "intent", kind: "project" },
    issue: { nodeType: "action", kind: "issue" },
  });
});
