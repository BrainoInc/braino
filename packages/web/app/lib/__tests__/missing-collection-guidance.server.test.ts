// Ported from hosted Braino (lib/__tests__/missing-collection-guidance.server.test.ts),
// for this instance's one workspace.
import { describe, expect, it } from "vitest";
import { buildMissingCollectionGuidance } from "../missing-collection-guidance.server";

describe("buildMissingCollectionGuidance", () => {
  // Agents never create collections here: a not-found collection sends the
  // agent to a person, who adds it in this Braino's one workspace.
  it("tells the agent a person creates the collection in this Braino's workspace", () => {
    const g = buildMissingCollectionGuidance({
      state: "not_found",
      identifier: "rido",
      host: "https://braino.test",
    });
    expect(g.status).toBe(404);
    const create = g.actions[0];
    expect(create?.explainer).toContain("https://braino.test/collections/add");
    expect(create?.explainer).toMatch(/a person creates collections, never agents/i);
    expect(create?.explainer).not.toContain("/new-workspace");
  });

  it("tells a caller without access to ask for it, not to fork the collection", () => {
    const g = buildMissingCollectionGuidance({
      state: "no_access",
      identifier: "collection_01X",
      host: "https://braino.test",
    });
    expect(g.status).toBe(403);
    expect(g.actions.map((a) => a.label)).toContain("Do NOT try to create a second collection");
    expect(g.actions[1]?.explainer).toContain("https://braino.test/mcp-tokens");
  });
});
