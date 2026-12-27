import { type PoolClient, recordQueryEvent, withClient, withTransaction } from "@braino/db";
import {
  DEFAULT_COLLECTION_TEMPLATES,
  MCP_OAUTH_SCOPE,
  type McpPrincipal,
  applyChangeset,
  createCollectionInWorkspace,
  createWorkspaceBrief,
  hookAgent,
  recordBriefFeedback,
  recordHookBriefing,
  searchWorkspaceRecords,
  unbriefedHookNote,
} from "@braino/host";
import { DECISION_CATEGORY_GUIDANCE, NODE_CATALOG } from "@braino/shared";
import { MAX_TOOLS, TOOL_NAME_LIMIT, TOOL_USE_LIMIT, readTools } from "./setup-tools";

import {
  PRIVATE_SUMMARY_MESSAGE,
  SETUP_SUMMARY_GUIDANCE,
  SETUP_SUMMARY_LIMIT,
  setupMessage,
  setupSummaryMessage,
} from "./agent-instructions";
import { pendingSetup, proposeSetup } from "./onboarding.server";

type RpcId = string | number | null;

interface RpcMessage {
  jsonrpc?: unknown;
  id?: RpcId;
  method?: unknown;
  params?: unknown;
}

const OAUTH_SECURITY = [{ type: "oauth2", scopes: [MCP_OAUTH_SCOPE] }] as const;
const AUTH_META = { securitySchemes: OAUTH_SECURITY } as const;

// A tool's display title and behavior hints, as hosted Braino gives them
// (BrainoInc/hosted-braino#2011, decision_01M9WZ62G2V5MN2VYDA6EAZNBE): MCP
// 2025-11-25 reads the title at the top level, older clients from the
// annotations, so both carry it. Every tool stays inside this instance's one
// workspace, never an arbitrary web target.
function hints(title: string, readOnlyHint: boolean, destructiveHint: boolean, idempotent = false) {
  return {
    title,
    annotations: {
      title,
      readOnlyHint,
      destructiveHint,
      idempotentHint: readOnlyHint || idempotent,
      openWorldHint: false,
    },
  };
}
const readOnly = (title: string) => hints(title, true, false);
const additive = (title: string) => hints(title, false, false);
const destructive = (title: string) => hints(title, false, true);

/** The plural types hosted's braino_capture names, read as core's node types. */
const NODE_TYPE_BY_SEGMENT = new Map<string, string>(
  Object.values(NODE_CATALOG)
    .filter((entry) => entry.capture === "generic")
    .flatMap((entry) => [
      [entry.segment, entry.type],
      [entry.type, entry.type],
    ]),
);

const TEMPLATE_NAMES = DEFAULT_COLLECTION_TEMPLATES.map((template) => template.name);

const TOOLS = [
  {
    name: "braino_propose_setup",
    ...additive("Save approved tools for collection recommendations"),
    description:
      "Only during the owner's requested setup. Show them their tools and uses and ask permission to save that list in Agents chats for collection recommendations. Anyone with access to Agents chats can read it. Send only the exact text they approve. This call writes the log. Never send chat history, credentials or private examples.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string" },
        approved_for_agents_chats: {
          type: "boolean",
          description:
            "Required for nonempty tools. Set true only after the owner explicitly approves saving the exact list in Agents chats.",
        },
        tools: {
          type: "array",
          maxItems: MAX_TOOLS,
          description: SETUP_SUMMARY_GUIDANCE,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "use"],
            properties: {
              name: { type: "string", minLength: 1, maxLength: TOOL_NAME_LIMIT },
              use: { type: "string", minLength: 1, maxLength: TOOL_USE_LIMIT },
            },
          },
        },
        summary: {
          type: "string",
          description:
            "Optional approved goals for recommendations only. Required when the user uses no tools. Never logged in Agents chats.",
          minLength: 1,
          maxLength: SETUP_SUMMARY_LIMIT,
        },
      },
      required: ["workspace", "tools"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_profile",
    ...readOnly("Show connected profile"),
    description:
      "Return the signed-in Braino profile represented by this connection. Use it to identify the connected self-hosted instance and account.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, pattern: "\\S" },
        name: { type: "string" },
        email: { type: "string" },
        nickname: { type: "string" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    _meta: { ...AUTH_META, "openai/profile": true },
  },
  {
    name: "braino_whoami",
    ...readOnly("Show connection access"),
    description:
      "Who this connection acts as, the workspace it reaches with your role, every collection you can use there with your role in each, and the workspace's constitution.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "The project's workspace handle (from .braino/workspace). Optional.",
        },
      },
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_list_workspaces",
    ...readOnly("List workspaces"),
    description:
      "List the one workspace this Braino deployment serves, with your role in it and the Agents chats collection where a chat's Log goes (every member writes there, a reader too).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: AUTH_META,
  },
  {
    name: "braino_brief",
    ...readOnly("Get a brief"),
    description:
      "Get binding rules, prior decisions, work in motion, and background before acting.",
    inputSchema: {
      type: "object",
      properties: {
        about: { type: "string", description: "What you are about to do." },
        touching: {
          type: "array",
          items: { type: "string" },
          description: "Files, URLs, record ids, or pull requests involved.",
        },
      },
      required: ["about"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_search",
    ...readOnly("Search records"),
    description:
      "Search workspace records. Use category:Design (or another exact category) for current decisions, including those with multiple categories.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "number", minimum: 1, maximum: 100 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_feedback",
    ...additive("Judge a result"),
    description: "Tell Braino whether a previous brief helped and, optionally, what was better.",
    inputSchema: {
      type: "object",
      properties: {
        result_id: { type: "string" },
        relevant: { type: "boolean" },
        better_answer_found: { type: "boolean" },
        better_answer: { type: "string" },
        better_answer_source: { type: "string" },
      },
      required: ["result_id", "relevant", "better_answer_found"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_get",
    ...readOnly("Read a record"),
    description: "Read one workspace record by its full Braino id.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_capture",
    ...additive("Capture a record"),
    description: [
      "Create a decision, intent, action, rule, log, evaluation, reference, state,",
      "or idea in a collection. Requires writer access or a matching per-type",
      "write grant. A Log's body is { prose, verb, happened_at, outputs }; the",
      "collection's api/authoring-contract.json defines every type. To replace a",
      "node, use braino_changeset's supersede op. Superseding the chat's one-line",
      "Log, once what came of it changes, revises that Log in place: a Log is never retired.",
      DECISION_CATEGORY_GUIDANCE,
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "Handle of the collection to write to." },
        type: {
          type: "string",
          description:
            "Node type: decision | intent | action | rule | log | eval | reference | state | idea. The plural is accepted too.",
        },
        body: {
          type: "object",
          description:
            "The node's `prose` plus its type's fields (e.g. a Log: { prose, verb, happened_at, outputs }).",
          additionalProperties: true,
        },
      },
      required: ["collection", "type", "body"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_relate",
    ...additive("Relate records"),
    description: [
      "Create an edge between two nodes in a collection (e.g. supports,",
      "constrained_by, attributed_to, derived_from, flows_to, relates_to).",
      "Needs write access to the edge type. An ACTIVE edge can only connect",
      "ACTIVE nodes; omit `lifecycle` and the edge is active when both ends",
      "are, else drafting.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "Handle of the collection." },
        edge_type: {
          type: "string",
          description: "Edge type, e.g. supports | constrained_by | attributed_to | flows_to.",
        },
        from_id: { type: "string", description: "Source node id." },
        to_id: { type: "string", description: "Target node id." },
        label: { type: "string", description: "Optional flows_to branch label." },
        condition: { type: "string", description: "Optional flows_to gateway condition." },
        lifecycle: {
          type: "string",
          enum: ["drafting", "queued", "active"],
          description: "Optional starting stage.",
        },
      },
      required: ["collection", "edge_type", "from_id", "to_id"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_changeset",
    ...destructive("Apply a changeset"),
    description: `Apply one atomic, policy-checked changeset to a collection. ${DECISION_CATEGORY_GUIDANCE}`,
    inputSchema: {
      type: "object",
      properties: {
        collection_handle: { type: "string" },
        operations: { type: "array", items: { type: "object" }, minItems: 1 },
        reason: { type: "string" },
      },
      required: ["collection_handle", "operations"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
  {
    name: "braino_create_collection",
    ...additive("Create a collection"),
    description: [
      "Create a collection in this workspace from one of Braino's templates. Each",
      "collection holds one kind of the project's knowledge. Needs the owner role,",
      "both yours and this connection's.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string", description: "The workspace's handle. Optional." },
        name: {
          type: "string",
          description: "Requested collection handle, e.g. 'acme-bugs'. A taken one gets a suffix.",
        },
        template: {
          type: "string",
          enum: TEMPLATE_NAMES,
          description: "Template for the collection's kind of knowledge.",
        },
        goal: {
          type: "string",
          description: "One sentence on what the collection is for. Default: the template's.",
        },
        privacy: { type: "string", enum: ["private", "public"], description: "Default private." },
      },
      required: ["name", "template"],
      additionalProperties: false,
    },
    _meta: AUTH_META,
  },
] as const;

export const MCP_TOOL_NAMES = TOOLS.map((tool) => tool.name);

/**
 * The names core's MCP server gave two tools before it took hosted's
 * (`braino_profile`, `braino_list_workspaces`): a client that listed the
 * tools before still calls them by their old names.
 */
const TOOL_ALIASES: Record<string, string> = {
  get_profile: "braino_profile",
  list_workspaces: "braino_list_workspaces",
};

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Tool arguments must be an object.");
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean.`);
  return value;
}

// MCP requires structuredContent to be an object; ChatGPT and Claude Code
// reject a result whose structuredContent is an array or a primitive.
function toolResult(value: object) {
  if (Array.isArray(value)) throw new Error("A tool result must be an object, not an array.");
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  };
}

/** A workspace handle the caller named must be this connection's. */
async function requireOwnWorkspace(principal: McpPrincipal, named: unknown): Promise<string> {
  const handle = await withClient(async (client) => {
    const found = await client.query<{ handle: string }>(
      "SELECT handle FROM workspaces WHERE id = $1",
      [principal.workspaceId],
    );
    return found.rows[0]?.handle ?? null;
  });
  if (!handle) throw new Error("This connection's workspace was not found.");
  const asked = optionalString(named);
  if (asked && asked !== handle && asked !== principal.workspaceId) {
    throw new Error(`This Braino serves one workspace, ${handle}; ${asked} is not on it.`);
  }
  return handle;
}

async function changeset(
  principal: McpPrincipal,
  collectionHandle: string,
  operations: unknown[],
  reason: string | null,
  tool: string,
) {
  return withClient((client) =>
    applyChangeset(client, {
      collectionHandle,
      actorId: principal.userId,
      operations,
      source: "mcp",
      reason,
      metadata: { auth: "bearer", client: principal.label ?? "MCP client", tool },
    }),
  );
}

async function callTool(requested: string, rawArguments: unknown, principal: McpPrincipal) {
  const name = TOOL_ALIASES[requested] ?? requested;
  const args = object(rawArguments ?? {});
  if (name === "braino_propose_setup") {
    const workspace = await requireOwnWorkspace(principal, string(args.workspace, "workspace"));
    const tools = readTools(args.tools);
    if (!tools) throw new Error("Send distinct tool names and a short use for each.");
    if (tools.length && args.approved_for_agents_chats !== true)
      throw new Error(
        "Ask the owner to approve saving the exact tool list in Agents chats before submitting it.",
      );
    const summary =
      args.summary === undefined && tools.length ? "" : string(args.summary, "summary");
    if (summary.length > SETUP_SUMMARY_LIMIT)
      throw new Error(`Keep the summary to ${SETUP_SUMMARY_LIMIT} characters or fewer.`);
    const saved = await proposeSetup(principal, tools, summary);
    if (!saved) throw new Error("No pending setup request for this owner.");
    return toolResult({
      workspace,
      log_id: saved.logId,
      review: "/onboarding",
      message: saved.logId
        ? "The approved list is saved in Agents chats. Review it in Braino and choose Continue for collection recommendations."
        : "Review the goals in Braino and choose Continue for collection recommendations.",
    });
  }
  if (name === "braino_profile") {
    const profile = await withClient(async (client) => {
      const found = await client.query<{
        id: string;
        name: string;
        email: string;
        workspace_name: string;
      }>(
        `SELECT u.id, coalesce(u.name, u.username) AS name, u.email,
                w.name AS workspace_name
           FROM users u
           JOIN workspace_users wu ON wu.user_id = u.id
           JOIN workspaces w ON w.id = wu.workspace_id
          WHERE u.id = $1 AND w.id = $2`,
        [principal.userId, principal.workspaceId],
      );
      return found.rows[0] ?? null;
    });
    if (!profile) throw new Error("Connected Braino profile not found.");
    return toolResult({
      id: profile.id,
      name: profile.name,
      email: profile.email,
      nickname: `${profile.name} · ${profile.workspace_name}`,
    });
  }
  if (name === "braino_list_workspaces") {
    const workspace = await withClient(async (client) => {
      const found = await client.query(
        `SELECT w.id, w.handle, w.name, w.constitution, wu.role,
                coalesce((
                  SELECT array_agg(c.handle ORDER BY c.created_at)
                    FROM collections c
                   WHERE c.workspace_id = w.id AND c.deleted_at IS NULL
                     AND c.data->>'template_handle' = 'agents-chats'
                ), '{}') AS agents_chats
           FROM workspaces w
           JOIN workspace_users wu ON wu.workspace_id = w.id
          WHERE w.id = $1 AND wu.user_id = $2`,
        [principal.workspaceId, principal.userId],
      );
      return found.rows[0] ?? null;
    });
    return toolResult({ workspaces: workspace ? [workspace] : [] });
  }
  if (name === "braino_whoami") {
    await requireOwnWorkspace(principal, args.workspace);
    const reach = await withClient(async (client) => {
      const who = await client.query<{
        id: string;
        name: string;
        email: string;
        workspace_id: string;
        workspace_handle: string;
        workspace_name: string;
        constitution: string;
        role: string;
      }>(
        `SELECT u.id, coalesce(u.name, u.username) AS name, u.email,
                w.id AS workspace_id, w.handle AS workspace_handle, w.name AS workspace_name,
                w.constitution, wu.role
           FROM users u
           JOIN workspace_users wu ON wu.user_id = u.id
           JOIN workspaces w ON w.id = wu.workspace_id
          WHERE u.id = $1 AND w.id = $2`,
        [principal.userId, principal.workspaceId],
      );
      const row = who.rows[0];
      if (!row) return null;
      const collections = await client.query(
        `SELECT c.handle, c.goal, c.visibility,
                coalesce(c.data->>'template_handle', '') AS template,
                coalesce(cu.role, wu.role) AS role
           FROM collections c
           LEFT JOIN collection_users cu ON cu.collection_id = c.id AND cu.user_id = $2
           LEFT JOIN workspace_users wu ON wu.workspace_id = c.workspace_id AND wu.user_id = $2
          WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
            AND (cu.user_id IS NOT NULL OR wu.user_id IS NOT NULL)
          ORDER BY c.handle`,
        [principal.workspaceId, principal.userId],
      );
      return { row, collections: collections.rows };
    });
    if (!reach) throw new Error("Connected Braino profile not found.");
    const { row, collections } = reach;
    return toolResult({
      user: { id: row.id, name: row.name, email: row.email },
      connection: { label: principal.label, role: principal.role },
      workspace: {
        id: row.workspace_id,
        handle: row.workspace_handle,
        name: row.workspace_name,
        role: row.role,
        constitution: row.constitution,
        collections,
      },
    });
  }
  if (name === "braino_brief") {
    const touching = Array.isArray(args.touching)
      ? args.touching.filter((value): value is string => typeof value === "string")
      : [];
    const brief = await withTransaction((client) =>
      createWorkspaceBrief(client, {
        workspaceId: principal.workspaceId,
        userId: principal.userId,
        agentLabel: principal.label,
        about: string(args.about, "about"),
        touching,
      }),
    );
    return toolResult(brief);
  }
  if (name === "braino_get") {
    const record = await withTransaction(async (client) => {
      const found = await client.query(
        `SELECT n.collection_id,n.id, c.handle AS collection_handle, n.node_type, n.lifecycle,
                n.prose, n.kind, n.locator, n.extra,
                n.created_at::text, n.updated_at::text
           FROM nodes n
           JOIN collections c ON c.id = n.collection_id AND c.deleted_at IS NULL
          WHERE n.id = $1 AND c.workspace_id = $2
            AND EXISTS (
              SELECT 1 FROM workspace_users wu
               WHERE wu.workspace_id = c.workspace_id AND wu.user_id = $3
            )`,
        [string(args.id, "id"), principal.workspaceId, principal.userId],
      );
      const row = found.rows[0];
      if (!row) return null;
      const { collection_id, ...record } = row;
      await recordQueryEvent(client, {
        workspaceId: principal.workspaceId,
        collectionId: collection_id,
        actor: principal.userId,
        source: "mcp",
        metadata: { auth: "bearer", client: principal.label ?? "MCP client", tool: "braino_get" },
      });
      return record;
    });
    if (!record) throw new Error("Record not found.");
    return toolResult(record);
  }
  if (name === "braino_search") {
    const query = string(args.query, "query");
    const requestedLimit = typeof args.limit === "number" ? args.limit : undefined;
    const results = await withClient(async (client) => {
      const searched = await searchWorkspaceRecords(client, {
        workspaceId: principal.workspaceId,
        userId: principal.userId,
        query,
        ...(requestedLimit === undefined ? {} : { limit: requestedLimit }),
      });
      await recordQueryEvent(client, {
        workspaceId: principal.workspaceId,
        actor: principal.userId,
        source: "mcp",
        searchedRecords: true,
        metadata: {
          auth: "bearer",
          client: principal.label ?? "MCP client",
          tool: "braino_search",
          query,
          result_ids: searched.map((row) => row.id),
        },
      });
      return searched;
    });
    return toolResult({ query, results });
  }
  if (name === "braino_capture") {
    const typeName = string(args.type, "type").toLowerCase();
    const nodeType = NODE_TYPE_BY_SEGMENT.get(typeName);
    if (!nodeType) throw new Error(`Unknown node type "${typeName}".`);
    const result = await changeset(
      principal,
      string(args.collection, "collection"),
      [{ op: "create", node_type: nodeType, body: object(args.body) }],
      null,
      "braino_capture",
    );
    return toolResult(result);
  }
  if (name === "braino_relate") {
    const result = await changeset(
      principal,
      string(args.collection, "collection"),
      [
        {
          op: "relate",
          relation_kind: string(args.edge_type, "edge_type"),
          from: string(args.from_id, "from_id"),
          to: string(args.to_id, "to_id"),
          ...(optionalString(args.label) ? { label: optionalString(args.label) } : {}),
          ...(optionalString(args.condition) ? { condition: optionalString(args.condition) } : {}),
          ...(optionalString(args.lifecycle) ? { lifecycle: optionalString(args.lifecycle) } : {}),
        },
      ],
      null,
      "braino_relate",
    );
    return toolResult(result);
  }
  if (name === "braino_changeset") {
    if (!Array.isArray(args.operations) || args.operations.length === 0) {
      throw new Error("operations must be a non-empty array.");
    }
    // Hosted's braino_changeset names the collection `collection`.
    const handle = string(args.collection_handle ?? args.collection, "collection_handle");
    const result = await changeset(
      principal,
      handle,
      args.operations,
      typeof args.reason === "string" ? args.reason.trim() || null : null,
      "braino_changeset",
    );
    return toolResult(result);
  }
  if (name === "braino_create_collection") {
    await requireOwnWorkspace(principal, args.workspace);
    const role = await withClient(async (client) => {
      const found = await client.query<{ role: string }>(
        "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
        [principal.workspaceId, principal.userId],
      );
      return found.rows[0]?.role ?? null;
    });
    if (role !== "owner" || principal.role !== "owner") {
      throw new Error("Creating a collection needs the owner role, yours and this connection's.");
    }
    const template = string(args.template, "template");
    if (!TEMPLATE_NAMES.includes(template)) throw new Error(`Unknown template "${template}".`);
    const privacy = optionalString(args.privacy) ?? "private";
    if (privacy !== "private" && privacy !== "public") {
      throw new Error('privacy must be "private" or "public".');
    }
    const goal = optionalString(args.goal);
    const created = await createCollectionInWorkspace({
      workspaceId: principal.workspaceId,
      requestedHandle: string(args.name, "name"),
      createdByUserId: principal.userId,
      visibility: privacy,
      templateHandle: template,
      autoSuffix: true,
      ...(goal ? { goal } : {}),
    });
    return toolResult({
      collection: {
        id: created.collectionId,
        handle: created.handle,
        goal: created.goal,
        template,
        visibility: privacy,
      },
    });
  }
  if (name === "braino_feedback") {
    await withClient((client) =>
      recordBriefFeedback(client, {
        resultId: string(args.result_id, "result_id"),
        userId: principal.userId,
        relevant: boolean(args.relevant, "relevant"),
        betterAnswerFound: boolean(args.better_answer_found, "better_answer_found"),
        betterAnswer: typeof args.better_answer === "string" ? args.better_answer : "",
        betterAnswerSource:
          typeof args.better_answer_source === "string" ? args.better_answer_source : "",
      }),
    );
    return toolResult({ ok: true });
  }
  throw new Error(`Unknown tool: ${requested}`);
}

async function connectionSummary(client: PoolClient, principal: McpPrincipal) {
  const { workspaceId, userId } = principal;
  if (principal.role === "owner") {
    const pending = await pendingSetup(client, workspaceId, userId);
    if (pending)
      return setupMessage(pending.handle, null, "tools", setupSummaryMessage(pending.handle));
  }
  // Readers finish onboarding when they sign in. Offer the private request
  // on that first connection, before the setup page disappears.
  if (!principal.firstConnection) return null;
  const invited = await client.query(
    `SELECT 1 FROM workspace_onboarding WHERE workspace_id=$1 AND user_id=$2 AND joined_as='invitee'`,
    [workspaceId, userId],
  );
  return invited.rows.length ? PRIVATE_SUMMARY_MESSAGE : null;
}

/** What the request around a message says: how to ask for sign-in, this instance's origin, and the hook's agent. */
export interface McpRequestContext {
  challenge?: string;
  /** This instance's public origin; without it, initialize reads nothing from the database. */
  origin?: string;
  /** The agent the Braino hook names (x-braino-agent), when the hook calls. */
  agent?: string | null;
}

export async function handleMcpMessage(
  message: RpcMessage,
  principal: McpPrincipal | null,
  {
    challenge:
      authenticationChallenge = 'Bearer error="invalid_token", error_description="Sign in to this Braino instance"',
    origin,
    agent,
  }: McpRequestContext = {},
) {
  const id = message.id ?? null;
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } };
  }
  if (message.id === undefined) return null;
  if (message.method === "initialize") {
    const params = object(message.params ?? {});
    // Clients that honor server instructions can offer the draft as soon as
    // the person connects. The copyable message also works in other clients.
    const instructions =
      principal && origin
        ? await withClient(async (client) => {
            const note = await unbriefedHookNote(client, {
              userId: principal.userId,
              clientName: principal.label ?? "",
              origin,
            });
            const summary = await connectionSummary(client, principal);
            if (!summary) return note;
            return [
              `Only in the user's interactive Braino setup conversation, start by listing the tools and their uses or asking for missing context. Skip it for unrelated work, unattended tasks or a request already handled.\n${summary}`,
              note,
            ]
              .filter(Boolean)
              .join("\n\n");
          }).catch(() => null)
        : null;
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion:
          typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "Braino", version: process.env.BRAINO_VERSION ?? "local" },
        ...(instructions ? { instructions } : {}),
      },
    };
  }
  if (message.method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (message.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (message.method === "tools/call") {
    if (!principal) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: "Authentication required for this Braino tool." }],
          _meta: { "mcp/www_authenticate": [authenticationChallenge] },
          isError: true,
        },
      };
    }
    try {
      const params = object(message.params);
      const name = string(params.name, "tool name");
      // The hook briefs over braino_brief, naming its agent: it is briefing.
      const briefed = name === "braino_brief" ? hookAgent(agent) : null;
      if (briefed) {
        await withClient((client) =>
          recordHookBriefing(client, { userId: principal.userId, agent: briefed }),
        );
      }
      const result = await callTool(name, params.arguments, principal);
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            { type: "text", text: error instanceof Error ? error.message : "Tool call failed." },
          ],
          isError: true,
        },
      };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}
