import { PLUGIN_CAPABILITY_CONTRACT_VERSIONS } from "./capabilities.js";
import { PluginContractError } from "./model-capability-contracts.js";

export const EMAIL_CAPABILITY_CONTRACT_VERSIONS = {
  "email.send": PLUGIN_CAPABILITY_CONTRACT_VERSIONS["email.send"],
} as const;

export type EmailCapabilityName = keyof typeof EMAIL_CAPABILITY_CONTRACT_VERSIONS;

/** Provider-neutral message. The installed plugin owns the sender identity. */
export interface EmailMessage {
  to: readonly string[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: readonly string[];
  /**
   * Extra headers, only the list-unsubscribe pair (RFC 2369, RFC 8058) that
   * lets a mail client unsubscribe its reader in one click. A provider that
   * can't set headers sends the message without them.
   */
  headers?: Readonly<Partial<Record<EmailHeaderName, string>>>;
}

/** The headers a plugin may be asked to set. */
export const EMAIL_HEADER_NAMES = ["List-Unsubscribe", "List-Unsubscribe-Post"] as const;
export type EmailHeaderName = (typeof EMAIL_HEADER_NAMES)[number];

export interface EmailSendResponse {
  externalId: string;
}

export interface EmailSendCapability {
  send(input: EmailMessage): Promise<EmailSendResponse>;
}

export interface EmailCapabilityContracts {
  "email.send": { input: EmailMessage; output: EmailSendResponse };
}

export type EmailCapabilityInput<K extends EmailCapabilityName> =
  EmailCapabilityContracts[K]["input"];
export type EmailCapabilityOutput<K extends EmailCapabilityName> =
  EmailCapabilityContracts[K]["output"];

function object(value: unknown, label: string, direction: "input" | "output") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PluginContractError(`${label} must be an object.`, direction);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
  direction: "input" | "output",
) {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown) {
    throw new PluginContractError(`${label} contains unknown field ${unknown}.`, direction);
  }
}

function text(value: unknown, label: string, direction: "input" | "output"): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new PluginContractError(`${label} is invalid.`, direction);
  }
  return value.trim();
}

function email(value: unknown, label: string): string {
  const normalized = text(value, label, "input");
  const displayAddress = normalized.match(/<([^<>]+)>$/)?.[1]?.trim();
  const address = displayAddress ?? normalized;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    throw new PluginContractError(`${label} is invalid.`, "input");
  }
  return normalized;
}

function addresses(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new PluginContractError(`${label} must contain at least one recipient.`, "input");
  }
  return value.map((address, index) => email(address, `${label} recipient ${index}`));
}

function optionalAddresses(value: unknown): readonly string[] | undefined {
  return value === undefined ? undefined : addresses(value, "Email replyTo");
}

function optionalBody(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new PluginContractError(`${label} is invalid.`, "input");
  }
  return value;
}

function optionalHeaders(value: unknown): EmailMessage["headers"] {
  if (value === undefined) return undefined;
  const headers = object(value, "Email headers", "input");
  const result: Partial<Record<EmailHeaderName, string>> = {};
  for (const [name, header] of Object.entries(headers)) {
    const known = EMAIL_HEADER_NAMES.find((allowed) => allowed === name);
    if (!known) throw new PluginContractError("Email headers are invalid.", "input");
    if (typeof header !== "string" || !header.trim() || header.length > 2_000) {
      throw new PluginContractError("Email headers are invalid.", "input");
    }
    // No line breaks: a header value must never start another header.
    if (/[\r\n]/.test(header)) {
      throw new PluginContractError("Email headers are invalid.", "input");
    }
    result[known] = header;
  }
  return result;
}

function parseSendInput(value: unknown): EmailMessage {
  const input = object(value, "Email input", "input");
  exactKeys(input, ["to", "subject", "text", "html", "replyTo", "headers"], "Email input", "input");
  const bodyText = optionalBody(input.text, "Email text");
  const html = optionalBody(input.html, "Email HTML");
  if (!bodyText && !html) {
    throw new PluginContractError("Email must contain text or HTML.", "input");
  }
  const replyTo = optionalAddresses(input.replyTo);
  const headers = optionalHeaders(input.headers);
  return {
    to: addresses(input.to, "Email to"),
    subject: text(input.subject, "Email subject", "input"),
    ...(bodyText ? { text: bodyText } : {}),
    ...(html ? { html } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(headers ? { headers } : {}),
  };
}

function parseSendOutput(value: unknown): EmailSendResponse {
  const output = object(value, "Email output", "output");
  exactKeys(output, ["externalId"], "Email output", "output");
  return { externalId: text(output.externalId, "Email externalId", "output") };
}

export function parseEmailCapabilityInput<K extends EmailCapabilityName>(
  _capability: K,
  value: unknown,
): EmailCapabilityInput<K> {
  return parseSendInput(value) as EmailCapabilityInput<K>;
}

export function parseEmailCapabilityOutput<K extends EmailCapabilityName>(
  _capability: K,
  value: unknown,
  _request: EmailCapabilityInput<K>,
): EmailCapabilityOutput<K> {
  return parseSendOutput(value) as EmailCapabilityOutput<K>;
}
