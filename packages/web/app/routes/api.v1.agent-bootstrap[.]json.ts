// GET /api/v1/agent-bootstrap.json — agent-facing bootstrap manifest.
// Ported from hosted Braino (routes/api.v1.agent-bootstrap[.]json.tsx).
//
// Returns the policies the caller has read-or-above access to:
//   - workspace_constitutions[]: the governing charter of the workspace the
//     caller reaches. Always shared with agents that have access to the
//     workspace.
//   - collection_policies[]: every collection the caller can read that has a
//     goal or an active policy.
//
// Each policy set exposes a single `policies` array; each policy carries its
// standalone `kind` (suggestion | deterministic | probabilistic) and predicate.
//
// The project owner can add, edit, or remove policies at any time — re-fetch
// this endpoint if you suspect they've changed mid-session.
//
// Auth: required (cookie session or MCP token bearer); 401 otherwise. Unlike
// hosted, this instance has no signed-out readers. A bearer caller receives
// only what its token reaches: its one workspace and the collections in it.
//
// Bearer callers also receive an `oauth_grant` object listing the token's
// grant set — `granted_workspace_ids` and the per-workspace role cap — so an
// agent knows which workspace its token already covers (a workspace grant is
// "live": any collection created in it afterwards is reachable, no re-auth).
// Cookie callers see `oauth_grant: null`.
import { buildAgentBootstrapBody } from "~/lib/agent-bootstrap-body";
import { loadBootstrapForPrincipal } from "~/lib/agent-bootstrap.server";
import { agentDisplayIdentity } from "~/lib/agent-identity.server";
import { authenticationRequired, getApiPrincipal } from "~/lib/api-auth.server";

export async function loader({ request }: { request: Request }) {
  const principal = await getApiPrincipal(request);
  if (!principal) return authenticationRequired();
  const { collectionPolicies, workspaceConstitutions } = await loadBootstrapForPrincipal(principal);
  const workspaceId = principal.workspaceId;
  return Response.json(
    buildAgentBootstrapBody({
      principal: agentDisplayIdentity(principal),
      oauthGrant:
        principal.via === "token" && workspaceId && principal.workspaceRole
          ? {
              granted_collection_ids: [] as string[],
              granted_collection_roles: {},
              granted_workspace_ids: [workspaceId],
              granted_workspace_roles: { [workspaceId]: principal.workspaceRole },
              grant_type: "regular" as const,
            }
          : null,
      collectionPolicies,
      workspaceConstitutions,
    }),
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
