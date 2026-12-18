import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { deliveryFor } from "../../../whatsapp/src/delivery.mjs";
import { createCollectionInWorkspace } from "../host.js";
import { createIncomingWebhook, deliverIncomingWebhook } from "../incoming-webhooks.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

// The braino-whatsapp daemon (packages/whatsapp) runs on a user's computer and
// delivers each message through an incoming webhook. This holds the two ends
// together: what the daemon sends is a changeset this server accepts into a
// Documents collection, the template its README tells the owner to pick (a
// Glossary, say, refuses it: an active Reference there needs a definition).

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;

describe("a WhatsApp message delivered by the braino-whatsapp daemon", () => {
  it("becomes one Reference in the webhook's collection, however often it is resent", async () => {
    const setup = await initializeSingleWorkspace(client(), {
      workspaceHandle: "acme",
      workspaceName: "Acme",
      ownerEmail: "owner@example.com",
      ownerUsername: "owner",
      ownerName: "Acme Owner",
      ownerPasswordHash: "scrypt$salt$key",
    });
    const collection = await createCollectionInWorkspace(
      {
        workspaceId: setup.workspace.id,
        requestedHandle: "whatsapp",
        createdByUserId: setup.owner.id,
        templateHandle: "documents",
      },
      client(),
    );
    const collectionId = collection.collectionId;
    const webhook = await createIncomingWebhook(client(), {
      workspaceId: setup.workspace.id,
      collectionId,
      userId: setup.owner.id,
      label: "WhatsApp",
    });
    const delivery = deliveryFor({
      groupId: "120363000000000001@g.us",
      groupName: "Product team",
      messageId: "ABC123",
      author: "Ada",
      text: "Ship it on Friday.",
      sentAt: "2026-12-18T10:00:00.000Z",
    });
    const input = {
      accessToken: webhook.accessToken,
      idempotencyKey: delivery.idempotencyKey,
      operations: delivery.body.operations,
      reason: delivery.body.reason,
    };

    const first = await deliverIncomingWebhook(client(), input);
    const again = await deliverIncomingWebhook(client(), input);

    expect(first.replayed).toBe(false);
    expect(again.replayed).toBe(true);
    const nodes = await db.query<{ node_type: string; lifecycle: string; prose: string }>(
      "SELECT node_type, lifecycle, prose FROM nodes WHERE collection_id = $1",
      [collectionId],
    );
    expect(nodes.rows).toEqual([
      {
        node_type: "reference",
        lifecycle: "active",
        prose: "Product team · Ada · 2026-12-18T10:00:00.000Z\n\nAda: Ship it on Friday.",
      },
    ]);
  });
});
