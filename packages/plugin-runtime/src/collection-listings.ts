/**
 * A collection listing is what the marketplace offers a workspace to add: the
 * kinds of record a collection keeps, the policies its agents follow, and,
 * when an app fills it, the source plugin and how the plugin's record types
 * become the collection's records. A record is a Braino node type with a
 * `kind` that tells records of one node type apart (a Meeting and a File are
 * both `reference`s). The core checks node types against its catalog; this
 * parser only checks shape, so the marketplace can validate listings with
 * nothing but this package.
 */

export interface CollectionRecordType {
  /** What people call one record, e.g. "Action item". Unique in a listing. */
  readonly name: string;
  /** The Braino node type it is stored as, e.g. "action". */
  readonly nodeType: string;
  /** Tells records of one node type apart, e.g. "action_item". */
  readonly kind?: string;
  readonly description: string;
  /** The fields a record carries beyond its text, e.g. ["assignee", "due"]. */
  readonly fields: readonly string[];
}

export interface CollectionListing {
  /** Publisher-scoped, e.g. "braino.meetings" or "kestrel.linear-roadmap". */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly publisher: string;
  /** Words people search for it by, beyond its name and description. */
  readonly keywords: readonly string[];
  /** A Braino code template the collection is made from; first-party listings only. */
  readonly template?: string;
  readonly records: readonly CollectionRecordType[];
  /** Plain rules every agent in a workspace that adds it follows. */
  readonly policies: readonly string[];
  /** The app that fills it, the source plugin that reads it, and which of its record types becomes which record. */
  readonly fillsFrom?: {
    /** The app's name as people know it, e.g. "Fireflies". */
    readonly app: string;
    readonly pluginId: string;
    readonly map: Readonly<Record<string, string>>;
  };
}

/**
 * What a collection is for. Every collection's listing names exactly one as
 * its category, and Add a collection lists collections under them, so someone
 * picks what they need first and then the app that fills it.
 */
export const COLLECTION_USE_CASES = [
  "Team communication and meetings",
  "Version control",
  "Issue tracking",
  "Docs and notes",
  "Decisions",
  "Product ideas",
  "Testing",
  "How your team works",
  "Agents",
] as const;

export type CollectionUseCase = (typeof COLLECTION_USE_CASES)[number];

/**
 * Chat and meetings were two use cases until they became one: a team talks in
 * both, and picks the apps for both in one place. Listings published under
 * either former name still belong to it.
 */
const FORMER_USE_CASES: Readonly<Record<string, CollectionUseCase>> = {
  "Team communication": "Team communication and meetings",
  Meetings: "Team communication and meetings",
};

/** The use case a collection listing's categories name, if they name exactly one. */
export function collectionUseCase(categories: readonly string[]): CollectionUseCase | undefined {
  const [only] = categories;
  if (categories.length !== 1 || only === undefined) return undefined;
  if (COLLECTION_USE_CASES.includes(only as CollectionUseCase)) return only as CollectionUseCase;
  return Object.hasOwn(FORMER_USE_CASES, only) ? FORMER_USE_CASES[only] : undefined;
}

/** What a source plugin says one document is, so the core can store it as a typed record. */
export interface ConnectorRecord {
  /** The plugin's name for this kind of item, e.g. "meeting" or "action_item". */
  type: string;
  /** Structured values the record keeps beyond its text. */
  fields?: Record<string, unknown>;
  /** Relations to other documents of the same source, by their external IDs. */
  links?: { relation: string; to: string }[];
}

const LISTING_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const RECORD_TYPE = /^[a-z][a-z0-9_]*$/;
const MAX_RECORDS = 12;
const MAX_FIELDS = 30;
const MAX_POLICIES = 20;
const MAX_KEYWORDS = 20;
const MAX_LINKS = 100;

function object(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, message: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(message);
  return value.trim();
}

function texts(value: unknown, max: number, count: number, message: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > count) throw new Error(message);
  return value.map((item) => text(item, max, message));
}

function record(value: unknown): CollectionRecordType {
  const input = object(value, "Collection records must be objects.");
  const name = text(input.name, 60, "Collection record names must be short text.");
  if (typeof input.nodeType !== "string" || !RECORD_TYPE.test(input.nodeType)) {
    throw new Error(`Collection record ${name} has an invalid node type.`);
  }
  if (
    input.kind !== undefined &&
    (typeof input.kind !== "string" || !RECORD_TYPE.test(input.kind))
  ) {
    throw new Error(`Collection record ${name} has an invalid kind.`);
  }
  const fields = texts(
    input.fields,
    40,
    MAX_FIELDS,
    `Collection record ${name} has invalid fields.`,
  );
  if (fields.some((field) => !RECORD_TYPE.test(field))) {
    throw new Error(`Collection record ${name} has invalid fields.`);
  }
  return Object.freeze({
    name,
    nodeType: input.nodeType,
    ...(input.kind ? { kind: input.kind as string } : {}),
    description: text(input.description, 300, `Collection record ${name} needs a description.`),
    fields: Object.freeze(fields),
  });
}

export function parseCollectionListing(value: unknown): Readonly<CollectionListing> {
  const input = object(value, "Collection listing must be an object.");
  if (typeof input.id !== "string" || !LISTING_ID.test(input.id)) {
    throw new Error("Collection identifier must be lowercase and dot- or dash-separated.");
  }
  if (typeof input.name !== "string" || !input.name.trim()) {
    throw new Error("Collection name is required.");
  }
  if (!Array.isArray(input.records) || input.records.length === 0) {
    throw new Error("A collection must keep at least one kind of record.");
  }
  if (input.records.length > MAX_RECORDS) {
    throw new Error(`A collection keeps at most ${MAX_RECORDS} kinds of record.`);
  }
  const records = input.records.map(record);
  const names = new Set(records.map((r) => r.name));
  if (names.size !== records.length) throw new Error("Collection record names must be unique.");
  if (
    input.template !== undefined &&
    (typeof input.template !== "string" || !LISTING_ID.test(input.template))
  ) {
    throw new Error("Collection template must be a template handle.");
  }
  let fillsFrom: CollectionListing["fillsFrom"];
  if (input.fillsFrom !== undefined) {
    const source = object(input.fillsFrom, "Collection fillsFrom must be an object.");
    if (typeof source.pluginId !== "string" || !LISTING_ID.test(source.pluginId)) {
      throw new Error("Collection fillsFrom needs a plugin identifier.");
    }
    const map = object(source.map, "Collection map must be an object.");
    for (const [from, to] of Object.entries(map)) {
      if (!RECORD_TYPE.test(from))
        throw new Error("Collection map keys must be lowercase record types.");
      if (typeof to !== "string" || !names.has(to)) {
        throw new Error(
          `Collection map sends ${from} to ${String(to)}, which the collection doesn't keep.`,
        );
      }
    }
    fillsFrom = Object.freeze({
      app: text(source.app, 60, "Collection fillsFrom needs the app's name."),
      pluginId: source.pluginId,
      map: Object.freeze({ ...(map as Record<string, string>) }),
    });
  }
  return Object.freeze({
    id: input.id,
    name: input.name.trim(),
    description: text(input.description, 600, "Collection description is required."),
    publisher: text(input.publisher, 80, "Collection publisher is required."),
    keywords: Object.freeze(
      texts(input.keywords, 40, MAX_KEYWORDS, "Collection keywords must be short text."),
    ),
    ...(input.template ? { template: input.template as string } : {}),
    records: Object.freeze(records),
    policies: Object.freeze(
      texts(
        input.policies,
        500,
        MAX_POLICIES,
        "Collection policies must be plain text of at most 500 characters.",
      ),
    ),
    ...(fillsFrom ? { fillsFrom } : {}),
  });
}

export function parseConnectorRecord(value: unknown): ConnectorRecord {
  const input = object(value, "Document record must be an object.");
  if (typeof input.type !== "string" || !RECORD_TYPE.test(input.type)) {
    throw new Error("Document record type must be lowercase.");
  }
  const parsed: ConnectorRecord = { type: input.type };
  if (input.fields !== undefined) {
    parsed.fields = { ...object(input.fields, "Document record fields must be an object.") };
  }
  if (input.links !== undefined) {
    if (!Array.isArray(input.links) || input.links.length > MAX_LINKS) {
      throw new Error(`Document record links must be a list of at most ${MAX_LINKS}.`);
    }
    parsed.links = input.links.map((link) => {
      const item = object(link, "Document record links need a relation and a target.");
      if (
        typeof item.relation !== "string" ||
        !RECORD_TYPE.test(item.relation) ||
        typeof item.to !== "string" ||
        !item.to ||
        item.to.length > 512
      ) {
        throw new Error("Document record links need a relation and a target.");
      }
      return { relation: item.relation, to: item.to };
    });
  }
  return parsed;
}
