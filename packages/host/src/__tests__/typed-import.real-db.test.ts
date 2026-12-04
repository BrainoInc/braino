import type { PoolClient } from "@braino/db";
import { expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { grantPluginCollection, syncPluginCollection } from "../marketplace.js";
import { installPlugin } from "../plugin-installations.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

const meetingDocs = {
  documents: [
    {
      externalId: "meeting-1",
      title: "Weekly sync",
      content: "We agreed to ship on Monday.",
      url: "https://app.fireflies.ai/view/meeting-1",
      updatedAt: "2026-11-01T00:00:00Z",
      record: { type: "meeting", fields: { duration_minutes: 30 } },
    },
    {
      externalId: "meeting-1#action-1",
      title: "Write the release checklist",
      content: "Grace writes the release checklist.",
      url: "https://app.fireflies.ai/view/meeting-1#action-1",
      updatedAt: "2026-11-01T00:00:00Z",
      record: {
        type: "action_item",
        fields: { assignee: "Grace" },
        links: [{ relation: "derived_from", to: "meeting-1" }],
      },
    },
    {
      externalId: "meeting-1#keywords",
      title: "Keywords",
      content: "release, checklist",
      url: "https://app.fireflies.ai/view/meeting-1#keywords",
      updatedAt: "2026-11-01T00:00:00Z",
    },
    {
      externalId: "meeting-1#ruling",
      title: "A ruling",
      content: "Not a kind of record this collection keeps.",
      url: "https://app.fireflies.ai/view/meeting-1#ruling",
      updatedAt: "2026-11-01T00:00:00Z",
      record: { type: "ruling" },
    },
  ],
  nextCursor: null,
};

it("stores mapped documents as typed records, links them, and skips what the collection's policies refuse", async () => {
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
  const subject = { workspaceId: first.workspace.id, userId: first.owner.id };
  await db.query(
    "INSERT INTO collections(id,workspace_id,owner_id,handle,data) VALUES ('c1',$1,$1,'meetings','{}')",
    [subject.workspaceId],
  );
  await db.query(
    `INSERT INTO policies(id, collection_id, kind, data, lifecycle)
     VALUES ('policy_types', 'c1', 'deterministic', $1::jsonb, 'active')`,
    [
      JSON.stringify({
        id: "policy_types",
        collection_id: "c1",
        kind: "deterministic",
        predicate: { sub_kind: "requires_node_type", node_types: ["reference", "action"] },
        lifecycle: "active",
      }),
    ],
  );
  const plugin = await installPlugin(client, {
    ...subject,
    manifest: {
      protocolVersion: 2,
      id: "braino.fireflies",
      name: "Fireflies",
      version: "1.1.0",
      capabilities: { "source.pull": 1 },
      permissions: { network: ["api.fireflies.ai"] },
    },
    component: Buffer.from("fixture"),
  });
  const grant = await grantPluginCollection(client, {
    ...subject,
    installationId: plugin.id,
    collectionId: "c1",
    digest: plugin.artifactDigest,
    manifest: plugin.manifest,
    records: {
      meeting: { nodeType: "reference", kind: "meeting" },
      action_item: { nodeType: "action", kind: "action_item" },
      ruling: { nodeType: "decision", kind: "ruling" },
    },
  });

  const counts = await syncPluginCollection(scope, grant, async () => meetingDocs);
  expect(counts).toMatchObject({ created: 3, skipped: 1 });

  const nodes = (
    await db.query<{ node_type: string; kind: string | null; locator: string; fields: unknown }>(
      `SELECT node_type, extra->>'record_kind' AS kind,
              COALESCE(locator, extra->>'source_url') AS locator, extra->'record_fields' AS fields
         FROM nodes WHERE collection_id = 'c1' ORDER BY 3`,
    )
  ).rows;
  expect(nodes).toEqual([
    {
      node_type: "reference",
      kind: "meeting",
      locator: "https://app.fireflies.ai/view/meeting-1",
      fields: { duration_minutes: 30 },
    },
    {
      node_type: "action",
      kind: "action_item",
      locator: "https://app.fireflies.ai/view/meeting-1#action-1",
      fields: { assignee: "Grace" },
    },
    {
      node_type: "reference",
      kind: null,
      locator: "https://app.fireflies.ai/view/meeting-1#keywords",
      fields: null,
    },
  ]);

  const edges = async () =>
    (
      await db.query<{ edge_type: string; from_node_type: string; to_node_type: string }>(
        "SELECT edge_type, from_node_type, to_node_type FROM edges WHERE collection_id = 'c1'",
      )
    ).rows;
  expect(await edges()).toEqual([
    { edge_type: "derived_from", from_node_type: "action", to_node_type: "reference" },
  ]);

  // A second identical sync changes nothing and adds no second link.
  expect(await syncPluginCollection(scope, grant, async () => meetingDocs)).toMatchObject({
    created: 0,
    updated: 0,
    unchanged: 3,
    skipped: 1,
  });
  expect(await edges()).toHaveLength(1);
});

it("refuses a document whose record isn't well formed", async () => {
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
  const subject = { workspaceId: first.workspace.id, userId: first.owner.id };
  await db.query(
    "INSERT INTO collections(id,workspace_id,owner_id,handle,data) VALUES ('c1',$1,$1,'meetings','{}')",
    [subject.workspaceId],
  );
  const plugin = await installPlugin(client, {
    ...subject,
    manifest: {
      protocolVersion: 2,
      id: "braino.fireflies",
      name: "Fireflies",
      version: "1.1.0",
      capabilities: { "source.pull": 1 },
      permissions: { network: ["api.fireflies.ai"] },
    },
    component: Buffer.from("fixture"),
  });
  const grant = await grantPluginCollection(client, {
    ...subject,
    installationId: plugin.id,
    collectionId: "c1",
    digest: plugin.artifactDigest,
    manifest: plugin.manifest,
  });
  const bad = {
    documents: [{ ...meetingDocs.documents[0], record: { type: "Meeting Notes" } }],
    nextCursor: null,
  };
  await expect(syncPluginCollection(scope, grant, async () => bad)).rejects.toThrow(
    /record type must be lowercase/i,
  );
});
