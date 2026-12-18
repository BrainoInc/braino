import { describe, expect, it } from "vitest";
import { createForwarder } from "../src/daemon.mjs";

const GROUP = "120363000000000001@g.us";
const groups = { [GROUP]: "Product team" };

function memoryOutbox() {
  let deliveries = [];
  return {
    add: (delivery) => {
      if (!deliveries.some((d) => d.idempotencyKey === delivery.idempotencyKey)) {
        deliveries.push(delivery);
      }
    },
    remove: (key) => {
      deliveries = deliveries.filter((d) => d.idempotencyKey !== key);
    },
    pending: () => [...deliveries],
  };
}

const text = (id, jid, words) => ({
  key: { remoteJid: jid, id, fromMe: false },
  pushName: "Ada",
  messageTimestamp: 1_797_000_000,
  message: { conversation: words },
});

function timers() {
  const scheduled = [];
  return {
    scheduled,
    setTimer: (run, wait) => {
      scheduled.push({ run, wait });
      return scheduled.length;
    },
    clearTimer: () => {},
  };
}

describe("the forwarder", () => {
  it("delivers messages from ticked groups and nothing else", async () => {
    const outbox = memoryOutbox();
    const sent = [];
    const forwarder = createForwarder({
      groups,
      outbox,
      deliver: async (delivery) => {
        sent.push(delivery);
        return { outcome: "delivered" };
      },
    });

    const kept = await forwarder.receive({
      type: "notify",
      messages: [
        text("1", GROUP, "Ship it on Friday."),
        text("2", "120363000000000002@g.us", "A group that is not ticked."),
        text("3", "2348000000000@s.whatsapp.net", "A private chat."),
      ],
    });

    expect(kept).toBe(1);
    expect(sent.map((d) => d.idempotencyKey)).toEqual([`whatsapp:${GROUP}:1`]);
    expect(JSON.stringify(sent)).not.toContain("private chat");
    expect(JSON.stringify(sent)).not.toContain("not ticked");
    expect(outbox.pending()).toEqual([]);
  });

  it("keeps a message while Braino is away and delivers it, in order, when it is back", async () => {
    const outbox = memoryOutbox();
    const clock = timers();
    const lines = [];
    let up = false;
    const sent = [];
    const forwarder = createForwarder({
      groups,
      outbox,
      deliver: async (delivery) => {
        if (!up) return { outcome: "retry", reason: "fetch failed" };
        sent.push(delivery.idempotencyKey);
        return { outcome: "delivered" };
      },
      log: (line) => lines.push(line),
      ...clock,
    });

    await forwarder.receive({ messages: [text("1", GROUP, "First.")] });
    await forwarder.receive({ messages: [text("2", GROUP, "Second.")] });
    expect(sent).toEqual([]);
    expect(outbox.pending()).toHaveLength(2);
    expect(clock.scheduled.map((timer) => timer.wait)).toEqual([5_000, 10_000]);
    expect(lines[0]).toContain("fetch failed");

    up = true;
    await clock.scheduled.at(-1).run();
    await forwarder.flush();
    expect(sent).toEqual([`whatsapp:${GROUP}:1`, `whatsapp:${GROUP}:2`]);
    expect(outbox.pending()).toEqual([]);
  });

  it("drops a message Braino refuses and carries on with the next", async () => {
    const outbox = memoryOutbox();
    const lines = [];
    const sent = [];
    const forwarder = createForwarder({
      groups,
      outbox,
      deliver: async (delivery) => {
        if (delivery.idempotencyKey.endsWith(":1")) {
          return { outcome: "rejected", reason: "This collection does not accept references." };
        }
        sent.push(delivery.idempotencyKey);
        return { outcome: "delivered" };
      },
      log: (line) => lines.push(line),
    });

    await forwarder.receive({
      messages: [text("1", GROUP, "Refused."), text("2", GROUP, "Accepted.")],
    });

    expect(sent).toEqual([`whatsapp:${GROUP}:2`]);
    expect(outbox.pending()).toEqual([]);
    expect(lines).toEqual([
      "Braino refused a message and it was dropped: This collection does not accept references.",
    ]);
  });
});
