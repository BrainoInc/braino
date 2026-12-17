// GET /api/v1/whoami.json — who is this token/session, and what can it
// touch? Returns the caller's name and username, credential-aware indicator
// prefix, principal kind, and the "levels of access" attached to the
// credential (a token's own grant when a bearer is present). Agents call
// this right after authenticating to tell the user their identity:
//
//   [🔮 Braino <token nickname> on behalf of <their name>], with these levels of access:
//     * <workspace/collection>: <role>
//
// Auth: requires a signed-in principal (cookie session or MCP token bearer).
// 401 when neither resolves. Ported from hosted Braino
// (routes/api.v1.whoami[.]json.tsx).
import { loadAgentIdentity } from "~/lib/agent-identity.server";
import { authenticationRequired, getApiPrincipal } from "~/lib/api-auth.server";

export async function loader({ request }: { request: Request }) {
  const principal = await getApiPrincipal(request);
  if (!principal) return authenticationRequired();
  return Response.json(await loadAgentIdentity(principal), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
