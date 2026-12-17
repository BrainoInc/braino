// The agent-bootstrap JSON body, shaped in ONE place so its field set and
// ORDER never drift. Ported from hosted Braino (packages/web/app/lib/agent-bootstrap-body.ts),
// without hosted's agent-instructions template and hook-token grant, which
// this instance doesn't have.
//
// The workspace constitution leads: it's the governing charter for the workspace's work that an
// agent should read BEFORE the per-collection policies, so `workspace_constitutions`
// comes first, not last. Pure (no IO) so the ordering is unit-testable without
// a database.

import type { CollectionPolicySet, WorkspaceConstitution } from "./agent-bootstrap.server";

export function buildAgentBootstrapBody<P, G>(input: {
  principal: P;
  oauthGrant: G;
  collectionPolicies: CollectionPolicySet[];
  workspaceConstitutions: WorkspaceConstitution[];
}) {
  return {
    workspace_constitutions: input.workspaceConstitutions,
    principal: input.principal,
    oauth_grant: input.oauthGrant,
    collection_policies: input.collectionPolicies,
  };
}
