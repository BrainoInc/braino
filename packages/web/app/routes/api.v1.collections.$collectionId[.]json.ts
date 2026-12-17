// GET /api/v1/collections/:collectionId.json — resolve a collection id to its
// current canonical handle. The collection ID never changes; the handle can.
// GitHub's `/repositories/{id}` plays the same role — agents that want a
// stable identifier across renames record the ID once and resolve it to the
// current handle as needed. Ported from hosted Braino
// (routes/api.v1.collections.$collectionId[.]json.tsx).
//
// Failure modes are de-conflated (matches /by-id/<id>/*): a missing id returns
// 404 with "no collection with this id exists" guidance, a real collection the
// caller can't read returns 403 with "ask the owner for access" guidance.
// Collection ids are 128-bit ULIDs, so existence-probing isn't a meaningful
// enumeration attack; a handle the caller can't read answers 404, so it never
// confirms a private name. Signed out answers 401.
import { authenticationRequired, getApiPrincipal, lookupCollection } from "~/lib/api-auth.server";
import { missingCollectionResponse } from "~/lib/missing-collection-guidance.server";
import { publicOrigin } from "~/lib/public-origin.server";

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { collectionId: string };
}) {
  const principal = await getApiPrincipal(request);
  if (!principal) return authenticationRequired();
  const host = publicOrigin(request);
  // The path param accepts either the ULID or the current handle.
  const found = await lookupCollection(principal, params.collectionId);
  if (found.state !== "ok") {
    const exists = found.state === "no_access" && found.collection.id === params.collectionId;
    return missingCollectionResponse({
      state: exists ? "no_access" : "not_found",
      identifier: params.collectionId,
      host,
    });
  }
  const { collection } = found;
  return Response.json({
    collection_id: collection.id,
    collection_handle: collection.handle,
    goal: collection.goal,
    workspace_handle: collection.workspace_handle,
    canonical_path: `/${collection.handle}`,
    visibility: collection.visibility,
  });
}
