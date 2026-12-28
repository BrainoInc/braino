/** The page where one app is connected, returning to `back` afterwards. */
export function connectAppHref(collectionId: string, back: string) {
  return `/collections/connect/${encodeURIComponent(collectionId)}?${new URLSearchParams({ next: back })}`;
}
