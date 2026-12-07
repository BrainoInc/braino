import type { useT } from "@braino/shared/i18n/react";
// Relative, so the public directory site can bundle this file as it stands.
import {
  type Need,
  PLUGIN_MANIFEST_IDS,
  PLUGIN_PAGE_IDS,
  type PluginPageId,
} from "./plugin-catalog";

type Translator = ReturnType<typeof useT>;

export function builtInPluginCopy(t: Translator, id: PluginPageId) {
  switch (id) {
    case "anthropic-chat":
      return {
        name: "Anthropic Chat",
        description: t("Use Claude for answers and summaries."),
        capability: t("Chat"),
      };
    case "ollama-chat":
      return {
        name: "Ollama Chat",
        description: t("Answer questions and write summaries privately with Ollama."),
        capability: t("Chat"),
      };
    case "ollama-embedding":
      return {
        name: "Ollama Embeddings",
        description: t("Power semantic search privately with Ollama."),
        capability: t("Embeddings"),
      };
    case "openai-chat":
      return {
        name: "OpenAI Chat",
        description: t("Use an OpenAI model for answers and summaries."),
        capability: t("Chat"),
      };
    case "openai-embedding":
      return {
        name: "OpenAI Embeddings",
        description: t("Use an OpenAI embedding model for semantic search."),
        capability: t("Embeddings"),
      };
    case "voyage-embedding":
      return {
        name: "Voyage Embeddings",
        description: t("Use Voyage embeddings for semantic search."),
        capability: t("Embeddings"),
      };
    case "slack":
      return {
        name: "Slack",
        description: t("Let your team talk to Señor Braino from Slack."),
        capability: t("Team chat"),
      };
    case "resend":
      return {
        name: "Resend",
        description: t("Send workspace email through your Resend account."),
        capability: t("Email delivery"),
      };
    case "smtp":
      return {
        name: "SMTP",
        description: t("Send workspace email through any mail server."),
        capability: t("Email delivery"),
      };
  }
}

/** What settings calls each need, and what the provider chosen for it does. */
export function needCopy(t: Translator, need: Need) {
  switch (need) {
    case "chat":
      return {
        title: t("Chat model"),
        description: t("Answers questions and writes summaries."),
      };
    case "embedding":
      return {
        title: t("Embedding model"),
        description: t("Finds records by meaning, not only matching words."),
      };
    case "email":
      return {
        title: t("Email delivery"),
        description: t("Sends this workspace's email."),
      };
    case "team-chat":
      return {
        title: t("Team chat"),
        description: t("Lets your team talk to Señor Braino where they already chat."),
      };
  }
}

const BUILT_IN_CAPABILITIES = {
  "anthropic-chat": "chat.complete",
  "ollama-chat": "chat.complete",
  "ollama-embedding": "embedding.embed",
  "openai-chat": "chat.complete",
  "openai-embedding": "embedding.embed",
  "voyage-embedding": "embedding.embed",
  slack: "team_chat.connect",
  resend: "email.send",
  smtp: "email.send",
} as const satisfies Record<PluginPageId, string>;

const BUILT_IN_CATEGORIES = {
  "chat.complete": "AI and LLM",
  "embedding.embed": "AI and LLM",
  "team_chat.connect": "Team Chat",
  "email.send": "Email",
} as const;

/** The plugins every Braino Open installation ships with, as directory listings. */
export function builtInPluginListings(t: Translator) {
  return PLUGIN_PAGE_IDS.map((id) => {
    const copy = builtInPluginCopy(t, id);
    const capability = BUILT_IN_CAPABILITIES[id];
    return {
      id: PLUGIN_MANIFEST_IDS[id],
      name: copy.name,
      description: copy.description,
      publisher: "Braino",
      builtIn: true,
      workspacePath: `/extensions/${id}`,
      listing: {
        support: "official" as const,
        categories: [BUILT_IN_CATEGORIES[capability]],
        featured: [],
        sourceUrl: "https://github.com/BrainoInc/braino",
        documentationUrl: "https://github.com/BrainoInc/braino#readme",
      },
      network: [],
      capabilities: [capability],
      settings: [],
      secrets: [],
      releaseKey: null,
      expandedAccess: false,
      grants: [],
      configuration: {},
    };
  });
}

/** A directory's plugins: the reviewed catalog first, then what is already built in. */
export function withBuiltInPlugins<Plugin extends { id: string }>(
  t: Translator,
  catalog: readonly Plugin[],
) {
  const listed = new Set(catalog.map((plugin) => plugin.id));
  return [...catalog, ...builtInPluginListings(t).filter((plugin) => !listed.has(plugin.id))];
}
