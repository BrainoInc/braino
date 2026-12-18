// The running daemon: takes each message WhatsApp hands the linked account,
// keeps only those from ticked groups, and delivers them to Braino in order,
// retrying while Braino or the network is away.

import { deliveryFor } from "./delivery.mjs";
import { selectMessage } from "./message.mjs";

const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 5 * 60_000;

export function createForwarder({
  groups,
  outbox,
  deliver,
  ownName = "",
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let flushing = null;
  let timer = null;
  let failures = 0;
  let stopped = false;

  async function drain() {
    for (const delivery of outbox.pending()) {
      if (stopped) return;
      const result = await deliver(delivery);
      if (result.outcome === "retry") {
        failures += 1;
        const wait = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), LONGEST_RETRY_MS);
        log(
          `Braino could not be reached (${result.reason}). Trying again in ${Math.round(wait / 1000)} s.`,
        );
        timer = setTimer(() => {
          timer = null;
          void flush();
        }, wait);
        return;
      }
      failures = 0;
      outbox.remove(delivery.idempotencyKey);
      if (result.outcome === "rejected") {
        log(`Braino refused a message and it was dropped: ${result.reason}`);
      }
    }
  }

  /** Delivers everything waiting. Calls made while one is running share its result. */
  function flush() {
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
    flushing ??= drain().finally(() => {
      flushing = null;
    });
    return flushing;
  }

  return {
    /** Handles one `messages.upsert` event. Returns how many messages were kept. */
    async receive(event) {
      let kept = 0;
      for (const message of event?.messages ?? []) {
        const selected = selectMessage(message, groups, { ownName });
        if (!selected) continue;
        outbox.add(deliveryFor(selected));
        kept += 1;
      }
      if (kept > 0) await flush();
      return kept;
    },
    flush,
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}
