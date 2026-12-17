// Ported from hosted Braino (lib/__tests__/agent-bootstrap-body.test.ts),
// without its agent-instructions and hook-token cases.
import { describe, expect, it } from "vitest";
import { buildAgentBootstrapBody } from "../agent-bootstrap-body";

const base = {
  principal: null,
  oauthGrant: null,
  collectionPolicies: [],
  workspaceConstitutions: [],
};

describe("buildAgentBootstrapBody", () => {
  it("leads with the workspace constitution — before the collection policies, not after", () => {
    const keys = Object.keys(buildAgentBootstrapBody(base));
    expect(keys[0]).toBe("workspace_constitutions");
    expect(keys.indexOf("workspace_constitutions")).toBeLessThan(
      keys.indexOf("collection_policies"),
    );
  });

  it("emits the SAME field order for a session and a token", () => {
    const session = Object.keys(buildAgentBootstrapBody({ ...base, principal: { username: "a" } }));
    const token = Object.keys(
      buildAgentBootstrapBody({
        ...base,
        principal: { username: "a" },
        oauthGrant: { granted_workspace_ids: ["workspace_x"] },
      }),
    );
    expect(token).toEqual(session);
  });
});
