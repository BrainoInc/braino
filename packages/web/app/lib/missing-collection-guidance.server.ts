// Shared guidance text for "this collection doesn't exist on this host" and
// "this collection exists but your credentials don't grant access." Both are
// dead ends without it — bare 404s with no next step — and the right
// recovery is wildly different between them (create-new vs ask-for-
// access). Conflating them would tell an inaccessible-but-real-collection
// caller to create a new collection, forking one when the real one is right
// there.
//
// Two call sites consume this:
//   - /by-id/<id>/...                   (404/403 body — plain text, curl reads)
//   - /api/v1/collections/<id>.json     (404/403 body — plain text, curl reads)
//
// Ported from hosted Braino (packages/web/app/lib/missing-collection-guidance.server.ts).
// This instance serves one workspace: a person creates collections in it on
// /collections/add, and agents connect on /mcp-tokens, so the steps point
// there instead of at hosted's workspace and token pages.
//
// Only a signed-in caller reaches this (a signed-out one gets 401), and only
// a collection's id, which is a 128-bit ULID and so not worth enumerating,
// tells "exists but not yours" apart; a handle the caller can't read answers
// not_found, so it never confirms that a private name is taken.

export type MissingCollectionState = "not_found" | "no_access";

export interface MissingCollectionAction {
  /** Short label for UI buttons / list bullets. */
  label: string;
  /** Optional shell command the user can run verbatim. */
  command?: string;
  /** One-sentence explainer for what this action does. */
  explainer: string;
}

export interface MissingCollectionGuidance {
  state: MissingCollectionState;
  /** HTTP status the route should use for this state. */
  status: 404 | 403;
  /** One-sentence headline (used at the top of the body). */
  title: string;
  /** Couple-sentence elaboration. */
  summary: string;
  /** Ordered list of recovery actions. */
  actions: MissingCollectionAction[];
}

export function buildMissingCollectionGuidance(args: {
  state: MissingCollectionState;
  /** The identifier the caller used — a collection id or collection handle. */
  identifier: string;
  /** Host URL like "https://braino.example". */
  host: string;
}): MissingCollectionGuidance {
  const { state, identifier, host } = args;
  if (state === "not_found") {
    return {
      state,
      status: 404,
      title: `No collection "${identifier}" exists on ${host}.`,
      summary:
        "Either the id is wrong (typo, deleted, wrong host) or no collection has been created yet under this id.",
      actions: [
        {
          label: "Create the collection in this Braino's workspace",
          explainer: `A person creates collections, never agents: ask a workspace owner to add one at ${host}/collections/add. Then connect to it via the MCP at ${host}/mcp, with a token from ${host}/mcp-tokens.`,
        },
        {
          label: "Recover the right id for an existing collection",
          explainer: `List the collections your credential can read at ${host}/api/v1/collections.json — typo? wrong host? If the one you want isn't there, ask a workspace owner for access.`,
        },
      ],
    };
  }
  // no_access
  return {
    state,
    status: 403,
    title: `The collection "${identifier}" exists on ${host}, but your credentials don't grant access.`,
    summary:
      "Your access credential resolves to a person who isn't a member of the workspace and has no grant on this collection.",
    actions: [
      {
        label: "Ask a workspace owner to grant access",
        explainer: `A workspace owner manages who has access at ${host}/collaborators.`,
      },
      {
        label: "Re-authorize with the right account",
        explainer: `Mint a fresh token at ${host}/mcp-tokens, or reconnect the MCP at ${host}/mcp, signed in as the person who has access.`,
      },
      {
        label: "Do NOT try to create a second collection",
        explainer:
          "The collection you want is already here; the fix is getting the right access, not creating a parallel collection alongside it.",
      },
    ],
  };
}

/**
 * Multi-line plain-text guidance for HTTP response bodies (404 / 403)
 * that curl users and raw agents read directly. Formatted so the
 * actions read as a numbered checklist.
 */
export function formatMissingCollectionText(g: MissingCollectionGuidance): string {
  const lines: string[] = [g.title, "", g.summary, ""];
  g.actions.forEach((a, i) => {
    lines.push(`${i + 1}. ${a.label}`);
    if (a.command) lines.push(`     $ ${a.command}`);
    lines.push(`     ${a.explainer}`);
    lines.push("");
  });
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Build a Response carrying the multi-line guidance with the right
 * HTTP status. Used by the by-id and collections/<id>.json routes.
 */
export function missingCollectionResponse(args: {
  state: MissingCollectionState;
  identifier: string;
  host: string;
}): Response {
  const g = buildMissingCollectionGuidance(args);
  return new Response(formatMissingCollectionText(g), {
    status: g.status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
