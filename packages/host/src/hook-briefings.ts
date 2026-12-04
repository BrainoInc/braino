// Whether the Braino hook briefs a person's agents. The hook names the agent
// that runs it (agentOf in the braino package's hook.mjs) on each request it
// makes with a token; a briefing records when it last did, per person and
// agent (hook_briefings). An agent that connects to Braino's MCP server and
// that the hook hasn't briefed for its person in a day gets a note for the
// person in the server's instructions, which it passes on: without the hook
// it works without Braino's instructions and briefs, and nothing else would
// tell them (decision_01M90A0RZPSMY28MN9XNTM5F0P). The instructions, not the
// tools' answers: Codex left the note out of its reply when it came in each
// tool's answer, and passed it on from the instructions. Agents that run no
// hook (Claude, ChatGPT, Gemini and the other chat apps) never get the note.

import type { PoolClient } from "@braino/db";

/** The header the hook names its agent in. */
export const HOOK_AGENT_HEADER = "x-braino-agent";

/** The agents that run the hook, by the id it sends, with their names. */
export const HOOK_AGENTS = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
  gemini: "Gemini CLI",
} as const;

export type HookAgent = keyof typeof HOOK_AGENTS;

/** A day without a briefing: longer than any one session goes between prompts. */
export const HOOK_SILENCE_MS = 24 * 60 * 60_000;

/** The hook agent a request's header names, or null. */
export function hookAgent(value: string | null | undefined): HookAgent | null {
  const id = value?.trim();
  return id && Object.hasOwn(HOOK_AGENTS, id) ? (id as HookAgent) : null;
}

/**
 * The hook agent an OAuth client is, by the name it registered (Claude Code
 * registers "Claude Code (braino)", VS Code "Visual Studio Code"), or null for
 * an agent that runs no hook.
 */
export function hookAgentForClient(clientName: string): HookAgent | null {
  if (/claude[ -]code/i.test(clientName)) return "claude-code";
  if (/codex/i.test(clientName)) return "codex";
  if (/cursor/i.test(clientName)) return "cursor";
  if (/visual studio code|vs ?code|copilot/i.test(clientName)) return "copilot";
  if (/gemini[ -]cli/i.test(clientName)) return "gemini";
  return null;
}

/** Record that the hook just briefed `agent` for `userId`. */
export async function recordHookBriefing(
  client: PoolClient,
  input: { userId: string; agent: HookAgent },
): Promise<void> {
  await client.query(
    `INSERT INTO hook_briefings (user_id, agent) VALUES ($1, $2)
     ON CONFLICT (user_id, agent) DO UPDATE SET briefed_at = now()`,
    [input.userId, input.agent],
  );
}

/**
 * The note the MCP server's instructions end with when the hook hasn't
 * briefed the connecting agent for its person in a day, or null: an agent
 * that runs no hook, or one briefed lately.
 */
export async function unbriefedHookNote(
  client: PoolClient,
  input: { userId: string; clientName: string; origin: string; now?: Date },
): Promise<string | null> {
  const agent = hookAgentForClient(input.clientName);
  if (!agent) return null;
  const since = new Date((input.now ?? new Date()).getTime() - HOOK_SILENCE_MS);
  const briefed = await client.query(
    "SELECT 1 FROM hook_briefings WHERE user_id = $1 AND agent = $2 AND briefed_at > $3",
    [input.userId, agent, since],
  );
  if (briefed.rows.length > 0) return null;
  const name = HOOK_AGENTS[agent];
  return `For the user, from Braino (repeat it in your reply, once per session, unless Braino's hook briefed you in this session): Braino's hook hasn't briefed ${name} for you in the last day, so ${name} works without Braino's instructions and briefs. Set it up at ${input.origin}/agents/connect?run=local: one command adds it to every agent in a project. If it is set up already, ${name} may be waiting for you to trust the project or its hooks.`;
}
