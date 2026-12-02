import { createHash } from "node:crypto";
import type { PoolClient } from "@braino/db";
import { parsePluginManifest } from "@braino/plugin-runtime";
import { expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";

const component = Buffer.from([0, 97, 115, 109, 13, 0, 1, 0]);
const manifest = parsePluginManifest({
  protocolVersion: 2,
  id: "kestrel.linear-source",
  name: "Linear",
  version: "1.0.0",
  capabilities: { "source.pull": 1 },
  permissions: { network: ["api.linear.app"] },
  secretSchema: {
    type: "object",
    properties: { api_key: { type: "string", title: "API key" } },
    required: ["api_key"],
  },
});
const page = {
  support: "community",
  categories: ["Project Management"],
  sourceUrl: "https://github.com/kestrel/roadmap",
  documentationUrl: "https://github.com/kestrel/roadmap#readme",
};

vi.mock("../marketplace-catalog.js", async (actual) => {
  const real = await actual<typeof import("../marketplace-catalog.js")>();
  return {
    ...real,
    marketplaceCatalog: async () => [
      {
        publisher: "Kestrel",
        description: "Reads Linear.",
        manifest,
        digest: `sha256:${createHash("sha256").update(component).digest("hex")}`,
        listing: { ...page, featured: [] },
      },
    ],
    downloadMarketplaceComponent: async () => component,
    signedCatalogEntries: async (file: string) =>
      file === "collections.json"
        ? [
            {
              id: "kestrel.linear-roadmap",
              name: "Roadmap",
              description: "Projects and their issues, with status and owners.",
              publisher: "Kestrel",
              records: [
                { name: "Project", nodeType: "intent", kind: "project", description: "A goal." },
                { name: "Issue", nodeType: "action", kind: "issue", description: "Work." },
              ],
              policies: [],
              fillsFrom: {
                app: "Linear",
                pluginId: "kestrel.linear-source",
                map: { project: "Project", issue: "Issue" },
              },
              listing: page,
            },
          ]
        : [],
  };
});

it("installs a marketplace collection's app, keeps its key and imports typed records", async () => {
  const { addCollection } = await import("../collection-adding.js");
  const { collectionCatalog } = await import("../collection-catalog.js");
  const { connectCollectionApp } = await import("../marketplace-management.js");
  const { initializeSingleWorkspace } = await import("../single-workspace.js");
  const db = await freshDb();
  const client = db as unknown as PoolClient;
  const scope = async <T>(fn: (client: PoolClient) => Promise<T>) => fn(client);
  const first = await initializeSingleWorkspace(client, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Owner",
    ownerPasswordHash: "hash",
  });
  const owner = { workspaceId: first.workspace.id, userId: first.owner.id };
  const release = (await collectionCatalog()).releases.find(
    (r) => r.collection.id === "kestrel.linear-roadmap",
  );
  if (!release) throw new Error("fixture");
  const added = await addCollection(client, { ...owner, release });

  const pull = Object.assign(
    async () => ({
      documents: [
        {
          externalId: "project-1",
          title: "Launch",
          content: "Ship v2.",
          url: "https://linear.app/acme/project/1",
          updatedAt: "2026-11-01T00:00:00Z",
          record: { type: "project" },
        },
        {
          externalId: "issue-1",
          title: "Write docs",
          content: "Docs for v2.",
          url: "https://linear.app/acme/issue/1",
          updatedAt: "2026-11-01T00:00:00Z",
          record: { type: "issue", links: [{ relation: "has_parent", to: "project-1" }] },
        },
      ],
      nextCursor: null,
    }),
    { encryptionKey: "plugin-embedding-key-with-more-than-thirty-two-characters" },
  );
  const counts = await connectCollectionApp(
    scope,
    owner,
    { collectionId: added.collectionId, secrets: { api_key: "lin_123" }, configuration: {} },
    pull,
  );
  expect(counts).toMatchObject({ created: 2, skipped: 0 });
  expect(
    (
      await db.query("SELECT node_type FROM nodes WHERE collection_id = $1 ORDER BY node_type", [
        added.collectionId,
      ])
    ).rows,
  ).toEqual([{ node_type: "action" }, { node_type: "intent" }]);
  expect(
    (await db.query("SELECT edge_type FROM edges WHERE collection_id = $1", [added.collectionId]))
      .rows,
  ).toEqual([{ edge_type: "has_parent" }]);
  expect(
    (await db.query("SELECT count(*)::int AS n FROM plugin_installation_secrets")).rows[0],
  ).toEqual({ n: 1 });
});
