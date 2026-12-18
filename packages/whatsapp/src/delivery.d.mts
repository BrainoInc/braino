export interface SelectedMessage {
  groupId: string;
  groupName: string;
  messageId: string;
  author: string;
  text: string;
  sentAt: string;
}

export interface Delivery {
  idempotencyKey: string;
  body: { reason: string; operations: Record<string, unknown>[] };
}

export type DeliveryResult =
  | { outcome: "delivered" }
  | { outcome: "retry"; reason: string; status?: number }
  | { outcome: "rejected"; reason: string; status: number };

export function parseWebhookUrl(value: unknown): string | Error;
export function deliveryFor(selected: SelectedMessage): Delivery;
export function deliver(input: {
  webhookUrl: string;
  delivery: Delivery;
  fetchImpl?: typeof fetch;
}): Promise<DeliveryResult>;
