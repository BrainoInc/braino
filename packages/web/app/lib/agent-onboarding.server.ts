import type { PoolClient } from "@braino/db";
import { agentProgressColumns, isPersonalWorkspace } from "@braino/host";
import type { AgentSetupView } from "@braino/ui";

// A version upgrade alone never enrolls an existing workspace. A new owner
// enters after choosing or skipping collections, an invitee on accepting.
export async function agentOnboarding(
  client: PoolClient,
  workspace: { id: string; handle: string },
  userId: string,
): Promise<AgentSetupView | null> {
  const {
    rows: [row],
  } = await client.query<{
    joined_as: AgentSetupView["joinedAs"];
    role: string;
    chats: string | null;
    mcp: boolean;
    wrote: boolean;
  }>(
    `
    SELECT o.joined_as, wu.role, (SELECT handle FROM collections
      WHERE workspace_id=wu.workspace_id AND deleted_at IS NULL AND data->>'template_handle'='agents-chats'
      ORDER BY created_at LIMIT 1) AS chats, ${agentProgressColumns}
    FROM workspace_users wu JOIN workspace_onboarding o USING (workspace_id,user_id)
    WHERE wu.workspace_id=$1 AND wu.user_id=$2`,
    [workspace.id, userId],
  );
  if (!row || row.wrote || (row.mcp && (!row.chats || row.role === "reader"))) return null;
  return {
    workspaceHandle: workspace.handle,
    personal: await isPersonalWorkspace(client, workspace.id),
    joinedAs: row.joined_as,
    pending: row.mcp ? "agent" : "mcp",
    agentsChatsHandle: row.chats,
  };
}
