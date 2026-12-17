import { listWorkspacesForUser } from "@braino/db";
import { getApiPrincipal } from "~/lib/api-auth.server";

export async function loader({ request }: { request: Request }) {
  const user = await getApiPrincipal(request);
  if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });
  const workspaces = await listWorkspacesForUser(user.userId);
  if (workspaces.length > 1) {
    return Response.json({ error: "Single-workspace invariant violated." }, { status: 500 });
  }
  return Response.json({
    workspaces: workspaces.map(({ id, handle, name, member_count }) => ({
      id,
      handle,
      name,
      member_count,
    })),
  });
}

export function action() {
  return Response.json(
    { error: "This deployment already owns its sole workspace." },
    { status: 405, headers: { Allow: "GET" } },
  );
}
