// GET /workspaces/<handle>/export.json: the workspace's data as one JSON file,
// for an owner to keep or move (lib/workspace-export.server.ts says what it
// holds and what it leaves out). Ported from hosted Braino
// (routes/workspaces.$workspaceHandle.export[.]json.tsx with its
// requireWorkspaceOwner), for this instance's one workspace: a handle that
// isn't it answers 404.
//
// Owners only, signed in through the browser: as on hosted, a request that
// carries an Authorization header is refused (403) even when its token is an
// owner's, so an agent's token never takes the whole workspace out. Signed
// out answers 401.
import { withClient } from "@braino/db";
import { getSingleWorkspaceState } from "@braino/host";
import { getCurrentUser } from "~/lib/current-user.server";
import { exportWorkspace } from "~/lib/workspace-export.server";

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { workspaceHandle: string };
}) {
  const bearer = request.headers.has("authorization");
  const user = bearer ? null : await getCurrentUser(request);
  if (!bearer && !user) {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }
  const found = await withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    if (!state.initialized || state.workspace.handle !== params.workspaceHandle) return null;
    const role = user
      ? (
          await client.query<{ role: string }>(
            "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
            [state.workspace.id, user.id],
          )
        ).rows[0]?.role
      : undefined;
    return { workspace: state.workspace, role };
  });
  if (!found) {
    return Response.json(
      { error: `Workspace "${params.workspaceHandle}" not found.` },
      { status: 404 },
    );
  }
  if (!user || found.role !== "owner") {
    return Response.json({ error: "Only workspace owners can export its data." }, { status: 403 });
  }
  return exportWorkspace(found.workspace, user.id, request);
}
