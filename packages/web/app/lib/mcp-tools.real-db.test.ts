// The tools hosted Braino's MCP server has and core's now shares
// (braino_capture, braino_relate, braino_whoami, braino_list_workspaces,
// braino_create_collection), against a real Postgres (PGlite).
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { type McpPrincipal, initializeSingleWorkspace } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { handleMcpMessage } from "./mcp-server";

let db: PGlite;
let restore: () => void;
let principal: McpPrincipal;

beforeEach(async () => {
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  const setup = await initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  const workspace = await db.query<{ id: string }>("SELECT id FROM workspaces");
  principal = {
    userId: setup.owner.id,
    workspaceId: workspace.rows[0].id,
    role: "owner",
    label: "Claude Code",
  };
});
afterEach(() => restore());

async function call(name: string, args: unknown, as: McpPrincipal = principal) {
  const response = (await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    as,
  )) as {
    result: {
      isError?: boolean;
      content: { text: string }[];
      structuredContent?: Record<string, unknown>;
    };
  };
  return response.result;
}

describe("hosted Braino's MCP tools on core", () => {
  it("lists the workspace with its Agents chats, under the old name too", async () => {
    const listed = await call("braino_list_workspaces", {});
    expect(listed.structuredContent).toEqual({
      workspaces: [
        expect.objectContaining({
          handle: "acme",
          role: "owner",
          agents_chats: ["acme-agents-chats"],
        }),
      ],
    });
    const old = await call("list_workspaces", {});
    expect(old.structuredContent).toEqual(listed.structuredContent);
    const profile = await call("get_profile", {});
    expect(profile.structuredContent).toMatchObject({ name: "Acme Owner" });
  });

  it("saves one categorized decision through the same tool the agent sees", async () => {
    const result = await call("braino_capture", {
      collection: "acme-decisions",
      type: "decisions",
      body: {
        prose: "Offer an agent connection during setup.",
        question: "How should setup start?",
        categories: ["Product", "Design"],
      },
    });
    expect(result.isError).toBeUndefined();
    expect(
      (
        await db.query(
          "SELECT extra->'categories' AS categories FROM nodes WHERE node_type='decision'",
        )
      ).rows,
    ).toEqual([{ categories: ["Product", "Design"] }]);
  });

  it("captures a Log, relates it, and shows it in whoami's reach", async () => {
    const captured = await call("braino_capture", {
      collection: "acme-agents-chats",
      type: "logs",
      body: {
        prose: "The owner asked for the MCP tools; they work.",
        verb: "chatted",
        happened_at: "2026-12-17T00:00:00Z",
      },
    });
    expect(captured.isError).toBeUndefined();
    const nodes = await db.query<{ id: string; node_type: string }>(
      "SELECT id, node_type FROM nodes WHERE prose LIKE 'The owner asked%'",
    );
    expect(nodes.rows).toEqual([expect.objectContaining({ node_type: "log" })]);

    const second = await call("braino_capture", {
      collection: "acme-agents-chats",
      type: "log",
      body: { prose: "A second Log.", verb: "chatted", happened_at: "2026-12-17T00:01:00Z" },
    });
    expect(second.isError).toBeUndefined();
    const ids = await db.query<{ id: string }>(
      "SELECT id FROM nodes WHERE node_type = 'log' ORDER BY created_at",
    );
    const related = await call("braino_relate", {
      collection: "acme-agents-chats",
      edge_type: "relates_to",
      from_id: ids.rows[0].id,
      to_id: ids.rows[1].id,
    });
    expect(related.isError).toBeUndefined();
    const edges = await db.query("SELECT 1 FROM edges");
    expect(edges.rows).toHaveLength(1);

    const whoami = await call("braino_whoami", { workspace: "acme" });
    expect(whoami.structuredContent).toMatchObject({
      connection: { label: "Claude Code", role: "owner" },
      workspace: {
        handle: "acme",
        role: "owner",
        collections: expect.arrayContaining([
          expect.objectContaining({ handle: "acme-agents-chats", template: "agents-chats" }),
        ]),
      },
    });
    const elsewhere = await call("braino_whoami", { workspace: "other" });
    expect(elsewhere.isError).toBe(true);
  });

  it("rejects an unknown node type", async () => {
    const result = await call("braino_capture", {
      collection: "acme-agents-chats",
      type: "potatoes",
      body: { prose: "x" },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Unknown node type");
  });

  it("creates a collection for an owner, and refuses a reader's connection", async () => {
    const created = await call("braino_create_collection", {
      name: "acme-faq",
      template: "faq",
      goal: "What customers ask.",
    });
    expect(created.structuredContent).toEqual({
      collection: expect.objectContaining({
        handle: "acme-faq",
        template: "faq",
        visibility: "private",
      }),
    });
    const refused = await call(
      "braino_create_collection",
      { name: "acme-ideas-2", template: "ideas" },
      { ...principal, role: "reader" },
    );
    expect(refused.isError).toBe(true);
  });
});

// Gold IDs are independent of the search implementation. Include secondary labels,
// misleading prose and records that must stay out of the default result set.
it("benchmarks Design decision retrieval through braino_search", async () => {
  const design = [
    ["Use a sticky header", ["Design"]],
    ["Make links underlined", ["Design"]],
    ["Remove the extra divider", ["Design"]],
    ["Keep captions below the video", ["Design"]],
    ["Give every icon a label", ["Design"]],
    ["Use a single column on phones", ["Design"]],
    ["Let the list scroll", ["design"]],
    ["Use a visible focus ring", ["DESIGN"]],
    ["Show the free plan first", ["Product", "Design"]],
    ["Offer a passkey button", ["Security", "Design"]],
    ["Show the agent first", ["Product", "Design"]],
    ["Mask personal fields on screen", ["Security", "Design"]],
  ] as const;
  const distractors = [
    ["Design decisions for the database", ["Architecture"]],
    ["Fund the design team", ["Product"]],
    ["Limit access to design files", ["Security"]],
    ["Shard by workspace", ["System Design"]],
    ["Design review", []],
    ["Price the add-on separately", ["Product"]],
    ["Previous palette", ["Design"], "retired"],
    ["Design decisions require approval", ["Design"], "active", "rule"],
  ] as const;
  for (const [index, row] of [...design, ...distractors].entries()) {
    const [prose, categories, lifecycle = "active", type = "decision"] = row;
    await db.query(
      `INSERT INTO nodes(id, collection_id, node_type, prose, extra, lifecycle)
       SELECT $1, id, $2, $3, $4::jsonb, $5 FROM collections WHERE handle='acme-decisions'`,
      [`${type}_${index}`, type, prose, JSON.stringify({ categories }), lifecycle],
    );
  }
  const search = async (query: string, limit = 50, as = principal) => {
    const response = await call("braino_search", { query, limit }, as);
    expect(response.isError).toBeUndefined();
    return (response.structuredContent?.results as { id: string }[]).map((row) => row.id);
  };
  const gold = design.map((_, i) => `decision_${i}`).sort();
  for (const query of [
    "Design decisions",
    "Show me the design decisions",
    "What are our design decisions?",
    "category:Design",
  ]) {
    const ids = await search(query);
    const correct = gold.filter((id) => ids.includes(id)).length;
    console.info("Decision retrieval", query, {
      correct,
      returned: ids.length,
      expected: gold.length,
    });
    expect.soft(ids.sort(), query).toEqual(gold);
  }
  expect(await search("category:system design")).toEqual(["decision_15"]);
  expect(await search("category:Missing")).toEqual([]);
  expect(await search("category:Design", 3)).toHaveLength(3);
  expect(await search("category:Design", 50, { ...principal, userId: "other" })).toEqual([]);
  expect(await search("database")).toContain("decision_12");
});
