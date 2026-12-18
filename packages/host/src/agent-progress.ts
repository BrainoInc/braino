// Both deployments use these projections with the workspace membership aliased as wu.
// Manual edits and imports never satisfy either agent step.
function byAgentOverApiSql(t: string): string {
  return `(${t}.source = 'mcp' OR (${t}.source = 'api' AND ${t}.metadata ? 'auth'))`;
}
function agentWorkedSql(): string {
  const by = (alias: string) => `AND ${alias}.actor = wu.user_id`;
  return `(EXISTS (
             SELECT 1 FROM changesets cs
               JOIN collections d ON d.id = cs.collection_id
              WHERE d.workspace_id = wu.workspace_id
                AND d.deleted_at IS NULL
                ${by("cs")}
                AND ${byAgentOverApiSql("cs")}
           )
           OR EXISTS (
             SELECT 1 FROM query_events q
              WHERE q.workspace_id = wu.workspace_id
                ${by("q")}
                AND ${byAgentOverApiSql("q")}
           ))`;
}

export const agentProgressColumns = `
         EXISTS (
           SELECT 1 FROM (
             SELECT user_id, grant_type, granted_workspace_ids, granted_collection_ids, revoked, expires_at FROM oauth_refresh_tokens WHERE user_id=wu.user_id
             UNION ALL
             SELECT user_id, grant_type, granted_workspace_ids, granted_collection_ids, revoked, expires_at FROM oauth_access_tokens WHERE user_id=wu.user_id
           ) rt
            WHERE rt.user_id = wu.user_id
              AND NOT rt.revoked
              AND rt.expires_at > now()
              AND (rt.grant_type = 'actor'
                OR wu.workspace_id = ANY (rt.granted_workspace_ids)
                OR EXISTS (
                  SELECT 1 FROM collections d
                   WHERE d.id = ANY (rt.granted_collection_ids)
                     AND d.workspace_id = wu.workspace_id
                     AND d.deleted_at IS NULL
                ))
         ) OR ${agentWorkedSql()} AS mcp,
         EXISTS (
           SELECT 1 FROM changesets cs
             JOIN collections d ON d.id = cs.collection_id
            WHERE d.workspace_id = wu.workspace_id
              AND d.deleted_at IS NULL
              AND d.data->>'template_handle' = 'agents-chats'
              AND cs.actor = wu.user_id
              AND ${byAgentOverApiSql("cs")}
         ) AS wrote
`;
