// /by-id/:collectionId[/...] — stable collection links. Ported from hosted
// Braino (routes/by-id.$collectionId.tsx).
//
// Collection handles are mutable; collection ids are not. UI surfaces that need a
// durable link should point here, then resolve to the current handle at
// click time. The redirect keeps the rest of the path intact, so
// /by-id/collection_.../decision_... lands on /<current-handle>/decision_...
//
// Signed out answers 401: this instance has no signed-out readers.
import { redirect } from "react-router";
import { getApiPrincipal, lookupCollection } from "~/lib/api-auth.server";
import { missingCollectionResponse } from "~/lib/missing-collection-guidance.server";
import { publicOrigin } from "~/lib/public-origin.server";

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { collectionId?: string; "*"?: string };
}) {
  const principal = await getApiPrincipal(request);
  if (!principal) {
    return new Response("Sign in to this Braino first.\n", {
      status: 401,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const collectionId = params.collectionId ?? "";
  const host = publicOrigin(request);
  const found = await lookupCollection(principal, collectionId);
  if (found.state !== "ok") {
    // Only an id, never a guessable handle, says the collection exists.
    const exists = found.state === "no_access" && found.collection.id === collectionId;
    return missingCollectionResponse({
      state: exists ? "no_access" : "not_found",
      identifier: collectionId,
      host,
    });
  }

  const splat = (params["*"] ?? "")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
  const path = splat ? `/${found.collection.handle}/${splat}` : `/${found.collection.handle}`;
  const search = new URL(request.url).search;
  return redirect(`${path}${search}`, 307);
}

export const action = loader;
