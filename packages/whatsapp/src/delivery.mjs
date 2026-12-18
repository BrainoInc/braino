// Turns a selected message into a Braino changeset and posts it to an incoming
// webhook (POST /api/v1/webhooks/<token>). The webhook's token reaches one
// collection and its owner can revoke it, so this is the only Braino credential
// the daemon holds (architectural decision_01MA4KFCCNRXJKB6MC127RH01Y).

const WEBHOOK_PATH = /^\/api\/v1\/webhooks\/braino_wh_[A-Za-z0-9_-]+$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REQUEST_TIMEOUT_MS = 30_000;

/** The webhook address, or an Error that says what is wrong with it. */
export function parseWebhookUrl(value) {
  let url;
  try {
    url = new URL(String(value).trim());
  } catch {
    return new Error("That is not a web address.");
  }
  const local = LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return new Error("The webhook address must start with https://.");
  }
  if (!WEBHOOK_PATH.test(url.pathname)) {
    return new Error(
      "That is not a Braino incoming webhook: its address ends in /api/v1/webhooks/braino_wh_….",
    );
  }
  return `${url.origin}${url.pathname}`;
}

/** One delivery: the changeset that stores the message, and the key that makes it safe to resend. */
export function deliveryFor(selected) {
  return {
    idempotencyKey: `whatsapp:${selected.groupId}:${selected.messageId}`,
    body: {
      reason: `WhatsApp message in ${selected.groupName}`,
      operations: [
        {
          op: "create",
          node_type: "reference",
          body: {
            lifecycle: "active",
            prose: `${selected.groupName} · ${selected.author} · ${selected.sentAt}\n\n${selected.author}: ${selected.text}`,
            whatsapp_group: selected.groupName,
            whatsapp_author: selected.author,
            source_updated_at: selected.sentAt,
          },
        },
      ],
    },
  };
}

/**
 * Posts one delivery. Returns:
 * - "delivered": Braino stored it, now or on an earlier attempt;
 * - "retry": Braino or the network was unavailable, so try again later;
 * - "rejected": Braino will never accept it (see `reason`), so drop it.
 */
export async function deliver({ webhookUrl, delivery, fetchImpl = fetch }) {
  let response;
  try {
    response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": delivery.idempotencyKey,
      },
      body: JSON.stringify(delivery.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return { outcome: "retry", reason: error instanceof Error ? error.message : String(error) };
  }
  if (response.ok) return { outcome: "delivered" };
  const reason = await failureReason(response);
  // 409: an earlier attempt with this key is still being stored.
  const later = response.status >= 500 || [408, 409, 425, 429].includes(response.status);
  return { outcome: later ? "retry" : "rejected", status: response.status, reason };
}

async function failureReason(response) {
  try {
    const body = await response.json();
    if (typeof body?.error === "string") return body.error;
  } catch {
    // Not JSON: the status is all there is.
  }
  return `Braino answered ${response.status}.`;
}
