// /agents/connect: where the Braino hook, the agent instructions and the MCP
// server's note send a person to connect their agents. This instance serves
// one workspace, so it leads straight to that workspace's Connect your agents
// page, keeping ?run= (local, cloud or personal) and the rest of the query.
import { withClient } from "@braino/db";
import { getSingleWorkspaceState } from "@braino/host";

export async function loader({ request }: { request: Request }) {
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) {
    return new Response(null, { status: 302, headers: { Location: "/" } });
  }
  const { search } = new URL(request.url);
  return new Response(null, {
    status: 302,
    headers: { Location: `/workspaces/${state.workspace.handle}/agent${search}` },
  });
}
