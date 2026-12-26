/** The first-run answers a setup link may fill in. Never the password. */
export const SETUP_LINK_FIELDS = [
  "workspace_name",
  "workspace_handle",
  "owner_name",
  "owner_username",
  "owner_email",
  "workspace_audience",
] as const;

/** Who the workspace is for, when whoever made the link already asked. */
export type SetupAudience = "personal" | "team";

/** The answer when it is one of the two, else undefined: anything else is asked again. */
export function setupAudience(value: unknown): SetupAudience | undefined {
  return value === "personal" || value === "team" ? value : undefined;
}

export type SetupLinkField = (typeof SETUP_LINK_FIELDS)[number];

/** What a setup link carries: the setup token, and answers the person already gave elsewhere. */
export interface SetupLink {
  token: string;
  values: Partial<Record<SetupLinkField, string>>;
}

const TOKEN = "setup";
const MAX_VALUE_LENGTH = 200;

/**
 * The link whoever runs a deployment gives the person who will own it, so
 * they create their workspace without finding or pasting the setup token.
 * Everything rides after the `#`: a browser never sends that part to a
 * server, so the token reaches no access log or proxy.
 */
export function setupLink(origin: string, token: string, values: SetupLink["values"] = {}): string {
  const carried = new URLSearchParams({ [TOKEN]: token });
  for (const field of SETUP_LINK_FIELDS) {
    const value = values[field]?.trim();
    if (value) carried.set(field, value);
  }
  return `${new URL("/", origin).href}#${carried}`;
}

/** Reads a setup link from an address's `#` part, or null when it is not one. */
export function readSetupLink(hash: string): SetupLink | null {
  const carried = new URLSearchParams(hash.replace(/^#/, ""));
  const token = carried.get(TOKEN)?.trim();
  if (!token) return null;
  const values: SetupLink["values"] = {};
  for (const field of SETUP_LINK_FIELDS) {
    const value = carried.get(field)?.trim();
    if (!value || value.length > MAX_VALUE_LENGTH) continue;
    if (field === "workspace_audience" && !setupAudience(value)) continue;
    values[field] = value;
  }
  return { token, values };
}
