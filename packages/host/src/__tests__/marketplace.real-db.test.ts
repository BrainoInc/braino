import type { PoolClient } from "@braino/db";
import { expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import {
  grantPluginCollection,
  revokePluginCollection,
  syncPluginCollection,
} from "../marketplace.js";
import { installPlugin } from "../plugin-installations.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

it("imports only into the selected collection and stops queued and in-flight syncs on revocation", async () => {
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
    "INSERT INTO collections(id,workspace_id,owner_id,handle,data) VALUES ('c1',$1,$1,'research','{}'),('c2',$1,$1,'private','{}')",
    [subject.workspaceId],
  );
  const plugin = await installPlugin(client, {
    ...subject,
    manifest: {
      protocolVersion: 2,
      id: "acme.notion",
      name: "Notion",
      version: "1.0.0",
      capabilities: { "source.pull": 1 },
      permissions: { network: ["api.notion.com"] },
    },
    component: Buffer.from("fixture"),
  });
  const options = {
    ...subject,
    installationId: plugin.id,
    collectionId: "c1",
    digest: plugin.artifactDigest,
    manifest: plugin.manifest,
  };
  await db.query(
    "INSERT INTO workspaces(id,handle,name,constitution) VALUES ('workspace_other','other','Other','')",
  );
  await db.query(
    "INSERT INTO collections(id,workspace_id,owner_id,handle,data) VALUES ('c3','workspace_other','workspace_other','foreign','{}')",
  );
  await expect(grantPluginCollection(client, { ...options, collectionId: "c3" })).rejects.toThrow(
    /unavailable/i,
  );
  await expect(
    grantPluginCollection(client, { ...options, userId: "user_visitor" }),
  ).rejects.toThrow(/owner/i);
  await expect(
    grantPluginCollection(client, { ...options, digest: "old-release" }),
  ).rejects.toThrow(/unavailable/i);
  await expect(
    grantPluginCollection(client, {
      ...options,
      manifest: { ...plugin.manifest, version: "0.9.0" },
    }),
  ).rejects.toThrow(/unavailable/i);
  const grant = await grantPluginCollection(client, options);
  const run = (pull: () => Promise<unknown>) => syncPluginCollection(scope, grant, pull);
  const pull = async () => ({
    documents: [
      {
        externalId: "interview",
        title: "Interview",
        content: "Research",
        url: "https://example.org/a",
        updatedAt: "2026-11-01T00:00:00Z",
      },
    ],
    nextCursor: null,
  });
  await run(pull);
  await run(pull);
  expect(
    (await db.query("SELECT collection_id FROM nodes WHERE locator='https://example.org/a'")).rows,
  ).toEqual([{ collection_id: "c1" }]);
  await expect(
    run(async () => {
      await revokePluginCollection(client, options);
      return { documents: [], nextCursor: null };
    }),
  ).rejects.toThrow();
  await expect(
    run(async () => {
      throw Error("should never invoke");
    }),
  ).rejects.toThrow(/grant|access|active/i);
  expect(
    (await db.query("SELECT lifecycle FROM nodes WHERE locator='https://example.org/a'")).rows,
  ).toEqual([{ lifecycle: "active" }]);
  const reapproved = await grantPluginCollection(client, options);
  await installPlugin(client, {
    ...subject,
    component: Buffer.from("fixture"),
    manifest: {
      ...plugin.manifest,
      version: "1.1.0",
      permissions: { network: ["api.notion.com", "export.example.org"] },
    },
  });
  await expect(syncPluginCollection(scope, reapproved, pull)).rejects.toThrow(/grant|active/i);
});
