export const PLUGIN_PAGE_IDS = [
  "anthropic-chat",
  "ollama-chat",
  "ollama-embedding",
  "openai-chat",
  "openai-embedding",
  "voyage-embedding",
  "slack",
  "resend",
  "smtp",
] as const;

export type PluginPageId = (typeof PLUGIN_PAGE_IDS)[number];

export function pluginPageId(value: string | undefined): PluginPageId | null {
  return PLUGIN_PAGE_IDS.find((candidate) => candidate === value) ?? null;
}

export const PLUGIN_MANIFEST_IDS = {
  "anthropic-chat": "braino.anthropic-chat",
  "ollama-chat": "braino.ollama-chat",
  "ollama-embedding": "braino.ollama-embedding",
  "openai-chat": "braino.openai-chat",
  "openai-embedding": "braino.openai-embedding",
  "voyage-embedding": "braino.voyage-embedding",
  slack: "braino.slack",
  resend: "braino.resend",
  smtp: "braino.smtp",
} as const satisfies Record<PluginPageId, string>;

/** What a workspace needs a provider for, as each appears in a settings URL. */
export const NEEDS = ["chat", "embedding", "email", "team-chat"] as const;
export type Need = (typeof NEEDS)[number];

export function needFrom(value: string | undefined): Need | null {
  return NEEDS.find((candidate) => candidate === value) ?? null;
}

/** The providers that ship with Braino for each need, in the order settings offers them. */
export const NEED_PLUGINS = {
  chat: ["ollama-chat", "anthropic-chat", "openai-chat"],
  embedding: ["ollama-embedding", "openai-embedding", "voyage-embedding"],
  email: ["resend", "smtp"],
  "team-chat": ["slack"],
} as const satisfies Record<Need, readonly PluginPageId[]>;

/** A built-in email provider. */
export type EmailPluginPageId = (typeof NEED_PLUGINS)["email"][number];

/** A built-in provider of one of the two models. */
export type ModelPluginPageId = (typeof NEED_PLUGINS)["chat" | "embedding"][number];

export function needOfPlugin(id: PluginPageId): Need {
  const found = NEEDS.find((need) => (NEED_PLUGINS[need] as readonly PluginPageId[]).includes(id));
  if (!found) throw new Error(`No need is met by ${id}.`);
  return found;
}

/** The plugin that ships with Braino under a manifest ID, if one does. */
export function builtInPluginFor(manifestId: string): PluginPageId | null {
  return PLUGIN_PAGE_IDS.find((id) => PLUGIN_MANIFEST_IDS[id] === manifestId) ?? null;
}

/** Where settings chooses a provider: one that ships with Braino, or a plugin the workspace added. */
export function defaultsPath(need: Need, provider?: string): string {
  return provider
    ? `/admin/defaults/${need}?${new URLSearchParams({ provider })}`
    : `/admin/defaults/${need}`;
}
