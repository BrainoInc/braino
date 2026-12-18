import type { CollectionRelease } from "@braino/host/marketplace";

/** One connection per native app. Marketplace grants are collection-specific. */
export function collectionConnection(
  collection: CollectionRelease["collection"],
  collectionId: string,
) {
  if (!collection.fillsFrom) return null;
  if (!collection.template) return `/collections/add/${collection.id}?connect=${collectionId}`;
  if (collection.fillsFrom.app === "GitHub") return "/integrations/github-app";
  return `/integrations#${collection.template}`;
}
