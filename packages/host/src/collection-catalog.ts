import {
  type CollectionListing,
  type CollectionRecordType,
  type CollectionUseCase,
  collectionUseCase,
  parseCollectionListing,
} from "@braino/plugin-runtime";
import { CATALOG_NODE_TYPES, type CatalogNodeType } from "@braino/shared";
import { findCollectionTemplateByName } from "./collection-templates.js";
import {
  type MarketplaceRelease,
  listingMetadata,
  publicLink,
  signedCatalogEntries,
} from "./marketplace-catalog.js";

/**
 * The collections a workspace can add: Braino's own, made from its code
 * templates, and the reviewed ones the marketplace signs into
 * `collections.json`, a file of its own beside `catalog.json` so that hosts
 * which only read plugins keep working. A collection someone adds is made from
 * its listing: its records become the collection's node-type policy, its
 * policies the collection's suggestions, and its map the grant that tells
 * imports what each document is.
 */
export interface CollectionRelease {
  collection: Readonly<CollectionListing>;
  listing: NonNullable<MarketplaceRelease["listing"]>;
  issuesUrl?: string;
}

const BRAINO = "Braino";

/**
 * The reviewed collections in a signed `collections.json` payload. An entry
 * this version can't keep (a newer shape, a node type it doesn't know) is left
 * out rather than failing the catalog; only Braino may point a collection at
 * one of its code templates.
 */
export function collectionReleases(entries: readonly unknown[]): CollectionRelease[] {
  const seen = new Set<string>();
  const releases: CollectionRelease[] = [];
  for (const entry of entries) {
    let collection: Readonly<CollectionListing>;
    try {
      collection = parseCollectionListing(entry);
    } catch {
      continue;
    }
    const raw = entry as { listing?: unknown; issuesUrl?: unknown };
    const listing = listingMetadata(raw.listing);
    // Its one category is its use case; one this version doesn't know waits for it.
    if (!listing || !collectionUseCase(listing.categories)) continue;
    if (!collection.records.every((record) => keepsNodeType(record))) continue;
    if (
      collection.template &&
      (collection.publisher !== BRAINO || !findCollectionTemplateByName(collection.template))
    ) {
      continue;
    }
    if (seen.has(collection.id)) throw new Error("Duplicate marketplace collection.");
    seen.add(collection.id);
    const issuesUrl = publicLink(raw.issuesUrl);
    releases.push({ collection, listing, ...(issuesUrl ? { issuesUrl } : {}) });
  }
  return releases;
}

function keepsNodeType(record: CollectionRecordType): boolean {
  return CATALOG_NODE_TYPES.includes(record.nodeType as CatalogNodeType);
}

type Record_ = { name: string; nodeType: CatalogNodeType; kind?: string; description: string };

interface BuiltIn {
  template: string;
  keywords: string[];
  records: Record_[];
  /** The app a native Braino integration fills it from. */
  app?: string;
  useCase: CollectionUseCase;
}

const decision = (area?: string): BuiltIn => ({
  template: area ? `${area}-decisions` : "decisions",
  keywords: [
    ...(area ? [area] : ["product", "architecture", "design", "security", "business"]),
    "decisions",
    "why",
    "adr",
    "choices",
  ],
  records: [
    {
      name: "Decision",
      nodeType: "decision",
      description: "The question, the choice, and the alternatives that lost and why.",
    },
    { name: "Rule", nodeType: "rule", description: "What every agent must follow because of it." },
  ],
  useCase: "Decisions",
});

const BUILT_INS: BuiltIn[] = [
  {
    template: "slack",
    app: "Slack",
    keywords: ["chat", "channels", "messages", "threads", "conversations"],
    records: [
      {
        name: "Thread",
        nodeType: "reference",
        description: "A public channel's conversation and its replies, kept in sync.",
      },
    ],
    useCase: "Team communication and meetings",
  },
  {
    template: "github-pull-requests",
    app: "GitHub",
    keywords: ["pull requests", "prs", "code review", "changes"],
    records: [
      {
        name: "Pull request",
        nodeType: "reference",
        description: "What changed, why, and what the review said.",
      },
    ],
    useCase: "Version control",
  },
  {
    template: "github-issues",
    app: "GitHub",
    keywords: ["issues", "bugs", "requests", "tickets"],
    records: [
      { name: "Issue", nodeType: "reference", description: "What it asks for, and its state." },
    ],
    useCase: "Issue tracking",
  },
  {
    template: "codebase",
    app: "GitHub",
    keywords: ["code", "repository", "source", "files"],
    records: [
      { name: "File", nodeType: "reference", description: "Its code, in step with the branch." },
    ],
    useCase: "Version control",
  },
  {
    template: "notion",
    app: "Notion",
    keywords: ["wiki", "docs", "pages", "handbook"],
    records: [{ name: "Page", nodeType: "reference", description: "Its text, kept in sync." }],
    useCase: "Docs and notes",
  },
  {
    template: "google-drive",
    app: "Google Drive",
    keywords: ["docs", "sheets", "slides", "files", "drive"],
    records: [{ name: "File", nodeType: "reference", description: "Its text, kept in sync." }],
    useCase: "Docs and notes",
  },
  decision(),
  decision("architectural"),
  decision("product"),
  decision("design"),
  decision("security"),
  {
    template: "documents",
    keywords: ["notes", "specs", "plans", "personal", "writing"],
    records: [{ name: "Document", nodeType: "reference", description: "A page, in Markdown." }],
    useCase: "Docs and notes",
  },
  {
    template: "ideas",
    keywords: ["ideas", "product", "opportunities", "experiments"],
    records: [
      { name: "Idea", nodeType: "idea", description: "The problem, the bet, and what came of it." },
    ],
    useCase: "Product ideas",
  },
  {
    template: "glossary",
    keywords: ["terms", "definitions", "vocabulary"],
    records: [
      { name: "Term", nodeType: "reference", description: "A word and what it means here." },
    ],
    useCase: "How your team works",
  },
  {
    template: "faq",
    keywords: ["questions", "answers", "support"],
    records: [
      { name: "Question", nodeType: "reference", description: "A question and its answer." },
    ],
    useCase: "How your team works",
  },
  {
    template: "process",
    keywords: ["processes", "workflows", "how we work", "bpmn"],
    records: [
      { name: "Step", nodeType: "action", description: "A step in the flow, and who does it." },
      { name: "Gateway", nodeType: "decision", description: "Where the flow branches." },
    ],
    useCase: "How your team works",
  },
  {
    template: "bugs",
    keywords: ["bugs", "errors", "defects", "broken"],
    records: [
      {
        name: "Bug",
        nodeType: "eval",
        description: "Expected against actual, and how to reproduce it.",
      },
    ],
    useCase: "Issue tracking",
  },
  {
    template: "org-chart",
    keywords: ["people", "roles", "team", "reporting"],
    records: [
      {
        name: "Seat",
        nodeType: "principal",
        description: "A role, who holds it, and who it reports to.",
      },
    ],
    useCase: "How your team works",
  },
  {
    template: "evals",
    keywords: ["evals", "ai", "tests", "benchmarks"],
    records: [
      { name: "Eval", nodeType: "eval", description: "A task, its dataset and how it's graded." },
    ],
    useCase: "Testing",
  },
  {
    template: "test-scenarios",
    keywords: ["qa", "tests", "scenarios", "runs"],
    records: [
      { name: "Scenario", nodeType: "eval", description: "What to check, and every run of it." },
    ],
    useCase: "Testing",
  },
  {
    template: "agents-chats",
    keywords: ["agents", "chats", "log", "history"],
    records: [
      { name: "Chat", nodeType: "log", description: "Who asked for what and what came of it." },
    ],
    useCase: "Agents",
  },
];

function builtIn(item: BuiltIn): CollectionRelease {
  const template = findCollectionTemplateByName(item.template);
  if (!template) throw new Error(`Built-in collection names unknown template ${item.template}.`);
  const collection = parseCollectionListing({
    id: `braino.${item.template}`,
    name: template.label,
    description: template.description,
    publisher: BRAINO,
    keywords: item.keywords,
    template: item.template,
    records: item.records,
    policies: [],
    // A native integration fills it: no marketplace plugin, nothing to map.
    ...(item.app
      ? { fillsFrom: { app: item.app, pluginId: `braino.${item.template}`, map: {} } }
      : {}),
  });
  return {
    collection,
    listing: {
      support: "official",
      categories: [item.useCase],
      featured: [],
      sourceUrl: "https://github.com/BrainoInc/braino",
      documentationUrl: "https://github.com/BrainoInc/braino#readme",
    },
  };
}

/** The collections every Braino ships, one for each code template people add themselves. */
export const BUILT_IN_COLLECTIONS: readonly CollectionRelease[] = Object.freeze(
  BUILT_INS.map(builtIn),
);

let cached: { until: number; result: Promise<CollectionRelease[]> } | undefined;

/** The marketplace's reviewed collections, cached for a minute; none until it publishes any. */
export function marketplaceCollections(): Promise<CollectionRelease[]> {
  if (!cached || cached.until <= Date.now()) {
    const result = signedCatalogEntries("collections.json", {
      maximumBytes: 4 * 1024 * 1024,
      missing: "empty",
    })
      .then(collectionReleases)
      .catch((error) => {
        if (cached?.result === result) cached = undefined;
        throw error;
      });
    cached = { until: Date.now() + 60000, result };
  }
  return cached.result;
}

/**
 * Every collection a workspace can add, Braino's own first. When the
 * marketplace can't be reached, Braino's own are still offered.
 */
export async function collectionCatalog(): Promise<{
  releases: CollectionRelease[];
  marketplaceUnavailable: boolean;
}> {
  try {
    const marketplace = await marketplaceCollections();
    const own = new Set(BUILT_IN_COLLECTIONS.map((release) => release.collection.id));
    return {
      releases: [
        ...BUILT_IN_COLLECTIONS,
        ...marketplace.filter((release) => !own.has(release.collection.id)),
      ],
      marketplaceUnavailable: false,
    };
  } catch {
    return { releases: [...BUILT_IN_COLLECTIONS], marketplaceUnavailable: true };
  }
}
