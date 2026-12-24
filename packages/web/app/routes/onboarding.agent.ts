import { withClient } from "@braino/db";
import { getSingleWorkspaceState } from "@braino/host";
import { agentOnboarding } from "~/lib/agent-onboarding.server";
import { getCurrentUser } from "~/lib/current-user.server";
export async function loader({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user?.hasName || !user.hasSecondFactor) throw new Response(null, { status: 403 });
  return withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    if (!state.initialized) throw new Response(null, { status: 404 });
    const view = await agentOnboarding(client, state.workspace, user.id);
    return Response.json(
      { pending: view?.pending ?? null },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  });
}
