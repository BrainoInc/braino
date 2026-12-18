import { describe, expect, it } from "vitest";
import { deliver, deliveryFor, parseWebhookUrl } from "../src/delivery.mjs";

const selected = {
  groupId: "120363000000000001@g.us",
  groupName: "Product team",
  messageId: "ABC123",
  author: "Ada",
  text: "Ship it on Friday.",
  sentAt: "2026-12-18T10:00:00.000Z",
};
const webhookUrl = "https://braino.example/api/v1/webhooks/braino_wh_abc";

describe("the changeset a message becomes", () => {
  it("creates one Reference, keyed so a resend is not stored twice", () => {
    expect(deliveryFor(selected)).toEqual({
      idempotencyKey: "whatsapp:120363000000000001@g.us:ABC123",
      body: {
        reason: "WhatsApp message in Product team",
        operations: [
          {
            op: "create",
            node_type: "reference",
            body: {
              lifecycle: "active",
              prose: "Product team · Ada · 2026-12-18T10:00:00.000Z\n\nAda: Ship it on Friday.",
              whatsapp_group: "Product team",
              whatsapp_author: "Ada",
              source_updated_at: "2026-12-18T10:00:00.000Z",
            },
          },
        ],
      },
    });
  });
});

describe("the webhook address", () => {
  it("accepts a Braino incoming webhook and drops anything after its path", () => {
    expect(parseWebhookUrl(` ${webhookUrl}?x=1#y `)).toBe(webhookUrl);
    expect(parseWebhookUrl("http://localhost:3000/api/v1/webhooks/braino_wh_abc")).toBe(
      "http://localhost:3000/api/v1/webhooks/braino_wh_abc",
    );
  });

  it("refuses plain http to another computer, and addresses that are not a webhook", () => {
    expect(parseWebhookUrl("http://braino.example/api/v1/webhooks/braino_wh_abc")).toBeInstanceOf(
      Error,
    );
    expect(parseWebhookUrl("https://braino.example/integrations")).toBeInstanceOf(Error);
    expect(parseWebhookUrl("braino_wh_abc")).toBeInstanceOf(Error);
  });
});

describe("delivering to Braino", () => {
  const delivery = deliveryFor(selected);

  it("posts the changeset with its idempotency key", async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return Response.json({ ok: true });
    };
    expect(await deliver({ webhookUrl, delivery, fetchImpl })).toEqual({ outcome: "delivered" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(webhookUrl);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers["idempotency-key"]).toBe(delivery.idempotencyKey);
    expect(JSON.parse(calls[0].init.body)).toEqual(delivery.body);
  });

  it("asks for a retry when Braino or the network is away", async () => {
    const down = async () => {
      throw new Error("fetch failed");
    };
    expect(await deliver({ webhookUrl, delivery, fetchImpl: down })).toEqual({
      outcome: "retry",
      reason: "fetch failed",
    });
    for (const status of [500, 503, 429, 409]) {
      const fetchImpl = async () => Response.json({ error: "Later." }, { status });
      expect((await deliver({ webhookUrl, delivery, fetchImpl })).outcome).toBe("retry");
    }
  });

  it("gives up when Braino will never accept it, and says why", async () => {
    const fetchImpl = async () =>
      Response.json({ ok: false, error: "Webhook token is invalid." }, { status: 401 });
    expect(await deliver({ webhookUrl, delivery, fetchImpl })).toEqual({
      outcome: "rejected",
      status: 401,
      reason: "Webhook token is invalid.",
    });
  });
});
