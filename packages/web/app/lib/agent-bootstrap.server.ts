// The agent-bootstrap manifest: the policies + workspace constitution an agent
// is handed. Ported from hosted Braino (packages/web/app/lib/agent-bootstrap.server.ts).
// Hosted reaches many workspaces and public collections; this instance has one
// workspace and no signed-out readers, so the manifest covers the collections
// the caller can read (api-auth.server) and the constitution of the workspace
// they reach.
import { type PoolClient, getWorkspaceConstitutionsByIds, withClient } from "@braino/db";
import type { WorkspaceConstitution } from "@braino/db";
import { type PolicyPredicate, agentInstructionOf } from "@braino/shared";
import { type ApiPrincipal, listReadableCollections } from "./api-auth.server.js";

export type { WorkspaceConstitution };

export interface PolicyArticle {
  id: string;
  /** suggestion | deterministic | probabilistic. */
  kind: string;
  /** suggestion / probabilistic: the natural-language instruction (else null). */
  agent_instruction: string | null;
  /** deterministic: the structured check (else the agent-instruction predicate). */
  predicate: PolicyPredicate | null;
  lifecycle: string | null;
}

export interface CollectionPolicySet {
  collection_id: string;
  collection_handle: string;
  /**
   * Project-owner-authored sentence (or template-seeded default)
   * describing what this collection is for. Rendered at the top of the
   * Collection's policy set so agents read the goal before the rules.
   * Empty string when unset.
   */
  goal: string;
  owner_id: string;
  policies: PolicyArticle[];
}

export interface BootstrapManifest {
  collectionPolicies: CollectionPolicySet[];
  workspaceConstitutions: WorkspaceConstitution[];
}

/** The active policies of one collection as articles, read on the given client. */
export async function queryPolicyArticles(
  c: PoolClient,
  collectionId: string,
): Promise<PolicyArticle[]> {
  const rows = await c.query<{
    id: string;
    kind: string | null;
    data: Record<string, unknown> | null;
    lifecycle: string | null;
  }>(
    `SELECT id, kind, data, lifecycle
       FROM policies
      WHERE collection_id = $1
        AND COALESCE(lifecycle, 'active') = 'active'
      ORDER BY created_at DESC`,
    [collectionId],
  );
  return rows.rows.map((row) => {
    const predicate = (row.data?.predicate ?? null) as PolicyPredicate | null;
    return {
      id: row.id,
      kind: row.kind ?? (typeof row.data?.kind === "string" ? row.data.kind : "suggestion"),
      agent_instruction: predicate ? agentInstructionOf(predicate) : null,
      predicate,
      lifecycle: row.lifecycle,
    };
  });
}

export async function loadBootstrapForPrincipal(
  principal: ApiPrincipal,
): Promise<BootstrapManifest> {
  const { collectionPolicies, workspaceIds } = await withClient(async (c) => {
    const accessible = await listReadableCollections(principal, c);
    const sets: CollectionPolicySet[] = [];
    for (const d of accessible) {
      const policies = await queryPolicyArticles(c, d.id);
      // A collection shows up in bootstrap when it has at least one policy
      // OR a non-empty goal — the goal is itself bootstrap context, not
      // just decoration on top of policies.
      if (policies.length === 0 && d.goal.length === 0) continue;
      sets.push({
        collection_id: d.id,
        collection_handle: d.handle,
        goal: d.goal,
        owner_id: d.owner_id,
        policies,
      });
    }
    // The workspace the caller is in, plus the one owning any collection
    // shared with them, so a workspace with no collections yet still
    // contributes its constitution.
    const ids = new Set(accessible.map((d) => d.workspace_id));
    if (principal.workspaceId) ids.add(principal.workspaceId);
    return { collectionPolicies: sets, workspaceIds: [...ids] };
  });
  const workspaceConstitutions = await getWorkspaceConstitutionsByIds(workspaceIds);
  return { collectionPolicies, workspaceConstitutions };
}
