import type { PoolClient } from "@braino/db";
import type { CollectionListing } from "@braino/plugin-runtime";
import type { CollectionRelease } from "./collection-catalog.js";
import type { CollectionTemplate, TemplatePolicy } from "./collection-templates.js";
import { createCollectionInWorkspace } from "./host.js";
import type { PluginRecordMap } from "./marketplace.js";

/**
 * Adding a collection from the catalog. One of Braino's own is made from its
 * code template; a marketplace collection is made from its listing, whose
 * records become a node-type policy (only those node types belong) and whose
 * policies become suggestions every agent is briefed with. The collection
 * remembers its listing, so connecting its app later knows what each imported
 * document becomes (`listingRecordMap`).
 */

function listingTemplate(listing: Readonly<CollectionListing>): CollectionTemplate {
  const nodeTypes = [...new Set(listing.records.map((record) => record.nodeType))];
  const policies: TemplatePolicy[] = [
    {
      policy: `Only ${listing.records.map((record) => record.name).join(", ")} belong here.`,
      predicate: { kind: "requires_node_type", node_types: nodeTypes },
    } as TemplatePolicy,
    ...listing.policies.map((policy) => ({ policy })),
  ];
  return {
    name: listing.id,
    label: listing.name,
    icon: "",
    description: listing.description,
    policies,
  };
}

/** The handle a collection is offered under: the workspace's handle, then what it keeps. */
export function suggestedCollectionHandle(
  workspaceHandle: string,
  collection: Pick<CollectionListing, "name" | "template">,
): string {
  return `${workspaceHandle}-${handleSuffix(collection.template ?? collection.name)}`;
}

function handleSuffix(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "collection"
  );
}

export async function addCollection(
  client: PoolClient,
  input: {
    workspaceId: string;
    userId: string;
    release: CollectionRelease;
    visibility?: "private" | "public";
    /**
     * The handle the owner chose. Taken, it fails ("already taken") rather
     * than picking another; left out, the suggested handle is used, with a
     * number after it when it is taken.
     */
    requestedHandle?: string;
  },
): Promise<{ collectionId: string; handle: string }> {
  const member = await client.query<{ handle: string }>(
    `SELECT w.handle FROM workspaces w
       JOIN workspace_users u ON u.workspace_id = w.id AND u.user_id = $2
      WHERE w.id = $1`,
    [input.workspaceId, input.userId],
  );
  const workspaceHandle = member.rows[0]?.handle;
  if (!workspaceHandle) throw new Error("Only a member of the workspace can add a collection.");
  const { collection } = input.release;
  const created = await createCollectionInWorkspace(
    {
      workspaceId: input.workspaceId,
      requestedHandle:
        input.requestedHandle ?? suggestedCollectionHandle(workspaceHandle, collection),
      createdByUserId: input.userId,
      visibility: input.visibility ?? "private",
      autoSuffix: input.requestedHandle === undefined,
      listingId: collection.id,
      ...(collection.template
        ? { templateHandle: collection.template }
        : { templateHandle: collection.id, template: listingTemplate(collection) }),
    },
    client,
  );
  return { collectionId: created.collectionId, handle: created.handle };
}

/** What imports store each of the plugin's record types as, from the collection's listing. */
export function listingRecordMap(listing: Readonly<CollectionListing>): PluginRecordMap {
  const records = new Map(listing.records.map((record) => [record.name, record]));
  return Object.fromEntries(
    Object.entries(listing.fillsFrom?.map ?? {}).flatMap(([type, name]) => {
      const record = records.get(name);
      return record
        ? [[type, { nodeType: record.nodeType, ...(record.kind ? { kind: record.kind } : {}) }]]
        : [];
    }),
  );
}
