// GET /api/v1/collections/<handle>/snapshot.json. Ported from hosted Braino
// (routes/api.v1.collections.$collectionHandle.snapshot[.]json.tsx). Hosted
// also lets its superadmins export any collection; this instance has none.
import { exportRetrievalSnapshot, withClient } from "@braino/db";
import { authenticationRequired, getApiPrincipal, lookupCollection } from "~/lib/api-auth.server";

function safeFilename(handle: string): string {
  return handle.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "collection";
}

/**
 * Owner-only, credential-free collection export for moving Braino knowledge
 * between deployments. The snapshot includes source content and embeddings,
 * but the database exporter deliberately replaces provider credentials with
 * inert values. The db package's `snapshot:retrieval restore` loads it into another
 * Braino.
 *
 * A collection's owner is a workspace owner, or a person the collection is
 * shared with as owner; a token exports only at an owner's role. A
 * collection the caller can't read answers 404, one it reads but doesn't own
 * 403.
 */
export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { collectionHandle: string };
}) {
  const principal = await getApiPrincipal(request);
  if (!principal) return authenticationRequired();
  const found = await lookupCollection(principal, params.collectionHandle);
  if (found.state !== "ok" || found.collection.handle !== params.collectionHandle) {
    return Response.json({ error: "Collection not found." }, { status: 404 });
  }
  if (found.role !== "owner") {
    return Response.json({ error: "Owner access required." }, { status: 403 });
  }
  const snapshot = await withClient((client) =>
    exportRetrievalSnapshot(client, found.collection.id, {
      appRevision: process.env.BRAINO_VERSION?.trim() || null,
    }),
  );
  const filename = `${safeFilename(found.collection.handle)}.snapshot.json`;
  return Response.json(snapshot, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
