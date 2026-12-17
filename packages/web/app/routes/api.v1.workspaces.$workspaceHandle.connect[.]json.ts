// POST /api/v1/workspaces/<handle>/connect.json: what `braino connect` (the
// braino package) needs to set up the agents on a computer, once its person
// signed in through the browser (/device). It answers the workspace's
// address; whether it is for personal use, so the command sets Braino up for
// every project, or a team's, so it sets up the project it runs in; Braino's
// MCP server and the hook script; and a token for the hook on this computer,
// named by `label`, which the command keeps in ~/.braino/hook-tokens.json.
//
// Errors: 401 without a token this instance takes, 404 for a workspace other
// than the one the token reaches.
import { withClient } from "@braino/db";
import {
  COMPUTER_LABEL_PREFIX,
  authenticateMcpToken,
  createMcpToken,
  isPersonalWorkspace,
} from "@braino/host";
import { mcpResource, publicOrigin } from "~/lib/public-origin.server";
import { MAX_FORM_BODY_BYTES, readBoundedJson } from "~/lib/request-body.server";

const noStore = { "Cache-Control": "no-store" };

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { workspaceHandle: string };
}) {
  if (request.method !== "POST") {
    return Response.json({ error: "method_not_allowed" }, { status: 405 });
  }
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(.+)$/i)?.[1]
    ?.trim();
  const principal = token
    ? await withClient((client) => authenticateMcpToken(client, token, mcpResource(request)))
    : null;
  if (!principal) {
    return Response.json({ error: "Sign in to this Braino first." }, { status: 401 });
  }
  let label = "braino connect";
  try {
    const body = (await readBoundedJson(request, MAX_FORM_BODY_BYTES)) as { label?: unknown };
    // Named for the computer, under the command's name, so Connect your
    // agents can list the computers the hook runs on (listConnectedAgents).
    if (typeof body?.label === "string" && body.label.trim()) {
      label = `${COMPUTER_LABEL_PREFIX}${body.label.trim()}`;
    }
  } catch {
    // No body: the token is named for the command.
  }
  const answer = await withClient(async (client) => {
    const found = await client.query<{ handle: string }>(
      "SELECT handle FROM workspaces WHERE id = $1",
      [principal.workspaceId],
    );
    if (found.rows[0]?.handle !== params.workspaceHandle) return null;
    const minted = await createMcpToken(client, {
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      label,
    });
    return {
      handle: params.workspaceHandle,
      personal: await isPersonalWorkspace(client, principal.workspaceId),
      hookToken: minted.accessToken,
    };
  });
  if (!answer) {
    return Response.json(
      { error: `This Braino has no workspace ${params.workspaceHandle} for you.` },
      { status: 404 },
    );
  }
  const host = publicOrigin(request);
  return Response.json(
    {
      workspace: answer.handle,
      url: `${host}/workspaces/${answer.handle}`,
      personal: answer.personal,
      mcp: mcpResource(request),
      hook_script: `${host}/agents/braino-hook.mjs`,
      hook_token: answer.hookToken,
    },
    { headers: noStore },
  );
}

export function loader() {
  return Response.json({ error: "method_not_allowed" }, { status: 405 });
}
