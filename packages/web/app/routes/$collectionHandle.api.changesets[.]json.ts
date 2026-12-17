import { withClient } from "@braino/db";
import { ChangesetError, applyChangeset } from "@braino/host";
import { getApiPrincipal, lookupCollection } from "~/lib/api-auth.server";
import {
  MAX_JSON_BODY_BYTES,
  RequestBodyError,
  readBoundedJson,
} from "~/lib/request-body.server.js";

export function loader() {
  return Response.json(
    {
      error:
        "Use POST with { operations: [...] }. See /<collection-handle>/api/authoring-contract.json for the supported operations.",
    },
    { status: 405, headers: { Allow: "POST" } },
  );
}

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { collectionHandle?: string };
}) {
  if (request.method !== "POST") {
    return Response.json({ error: "Use POST." }, { status: 405, headers: { Allow: "POST" } });
  }
  const user = await getApiPrincipal(request);
  if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });
  if (user.via === "token") {
    // A token writes only within its grant: a collection of its workspace, at
    // a writer's role or above. A session is judged by applyChangeset alone.
    const found = await lookupCollection(user, params.collectionHandle ?? "");
    if (found.state !== "ok") {
      return Response.json({ ok: false, error: "Collection not found." }, { status: 404 });
    }
    if (found.role === "reader") {
      return Response.json(
        { ok: false, error: "This token can only read this collection." },
        { status: 403 },
      );
    }
  }
  let body: { operations?: unknown; reason?: unknown };
  try {
    body = (await readBoundedJson(request, MAX_JSON_BODY_BYTES)) as {
      operations?: unknown;
      reason?: unknown;
    };
  } catch (error) {
    if (error instanceof RequestBodyError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
  try {
    const result = await withClient((client) =>
      applyChangeset(client, {
        collectionHandle: params.collectionHandle ?? "",
        actorId: user.userId,
        operations: body.operations,
        source: "api",
        reason: typeof body.reason === "string" ? body.reason.trim() || null : null,
        metadata: {
          route: "changesets",
          ...(user.via === "token"
            ? { auth: "bearer", client: user.tokenLabel ?? "MCP client" }
            : {}),
        },
      }),
    );
    return Response.json(result);
  } catch (error) {
    if (error instanceof ChangesetError) {
      return Response.json(
        {
          ok: false,
          error: error.message,
          code: error.code,
          ...(error.operationIndex === undefined ? {} : { op_index: error.operationIndex }),
        },
        { status: error.status },
      );
    }
    throw error;
  }
}
