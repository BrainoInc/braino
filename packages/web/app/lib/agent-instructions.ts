// The instructions a person gives their agent to use Braino. The person
// connects Braino to the agent first (Alexander, 2026-10-09; Mutay,
// 2026-12-03: on the workspace's agents page, which /agents/connect leads
// to), so the agent gets them with the MCP server. Each new thread opens on
// asking the user whether to use Braino for it, and in which workspace
// (Alexander, 2026-10-20; decision_01M5DTG8JAH9SJ8WC79MG4HBEJ). In each
// thread that says Yes, the agent briefs first and records what the
// workspace's constitution asks, which the brief's first tier opens with: the
// instructions name no collection, since a workspace may not have one
// (Alexander, 2026-10-21: "the instructions shouldn't make reference to it.
// The Constitutions should.").
// Claude Code, Codex, Gemini CLI, GitHub Copilot and Cursor run the Braino hook
// (the braino package's hook.mjs), which loads them from Braino at the start of every
// session (Copilot's coding agent and Cursor's cloud agents too, from the
// hook files their repository commits; Alexander, 2026-11-04), so no project
// keeps a copy and none goes stale (Alexander, 2026-10-07: with the hook,
// forget about AGENTS.md); the project keeps only the workspace to recommend,
// in .braino/workspace. An agent that runs no hook keeps the same few lines in
// its own custom instructions instead (customInstructions;
// decision_01M5CK5X32FPFQ2FGPA0FVJCWZ), as the workspace's agents page shows
// for each app. A Codex cloud task loads no MCP server and
// runs no hook, so its environment keeps a Braino key as $BRAINO_TOKEN, the agent
// calls Braino's tools over HTTPS with it, and the repository's AGENTS.md, which
// every task reads, points here (Alexander, 2026-10-21, choosing to "Build the
// cloud key"; decision_01M5GAYJBEWHXWKXQAZ5XHP9BR). That section says outright
// that tasks there have Braino, not as a plugin, and is committed: on
// 2026-10-29 a new task asked "Got access to Braino?" searched Codex's plugins,
// found none and said no, while the setup task's environment was still
// unpublished (Alexander: "Something is wrong"). An environment can hold
// several repositories, and a task then starts in the folder above them,
// where Codex reads no repository's AGENTS.md: on 2026-11-12 one started in
// /workspace, beside /workspace/sales/AGENTS.md, and skipped Braino. So the
// section is kept in both places (Alexander, "Stop Codex Cloud tasks skipping
// Braino": "Shouldn't it add, then, in both places?"): in every repository's
// AGENTS.md, by pull request, and in the AGENTS.md of the folder above them,
// which the line the environment's install script runs leaves there
// (agentsMdSection; install-commit-gate in the braino package's hook.mjs). Only a
// person can put that line in an environment, and a cloud task runs no script
// that could tell Braino it is missing, so the task checks for what the line
// leaves, the hook saved as ~/.braino/hook.mjs, which a published environment
// starts every task with, and tells the user when it isn't there (Alexander,
// 2026-11-12, "Make agents aware of outdated instructions").
//
// This is the one agent-instructions template in Braino. The /agents page and
// its plain-text copy (which the hook reads), the Tokens page, the hosted MCP
// server's instructions and the agent bootstrap all hand over this text;
// everything else that talks to agents points at /agents.
//
// Claude Code keeps just the first 4096 characters of an MCP server's
// instructions, so the text stays under.
//
// Each paragraph and list item is one line: the page's box wraps the text to
// its own width.

import { saveHookScript } from "~/lib/braino-hook-install";

/** The line the Braino hook adds before every user message, from agentInstructionsAt. */
export const BRAINO_REMINDER =
  "Braino, if the user chose it for this thread: braino_brief before you act, and record what the workspace's constitution asks as it happens.";

/**
 * The line the Braino hook sends back as another turn when an agent that no
 * hook can brief per prompt stops (Copilot's agentStop, Cursor's stop after
 * a turn that edited files), from agentInstructionsAt: the record is due at
 * the end, after a long context, which is where instructions read at the
 * start get forgotten (Alexander, 2026-11-04, "Find options more reliable
 * than agents.md").
 */
export const BRAINO_STOP =
  "Braino, if the user chose it for this thread: before you stop, record what this turn decided and did as the workspace's constitution asks, with braino_capture, and end each commit message with your latest brief's Braino-Brief line. If there is nothing to record, say so in one line.";

/** What an agent asks the user before anything else in a new thread (Alexander, 2026-10-20). */
export const USE_BRAINO_QUESTION = "Would you like to use Braino for this thread?";

/** The page that shows the block, where every pointer for agents leads. */
export const AGENT_INSTRUCTIONS_PATH = "/agents";

/** The page that walks a person through connecting Braino to their agent. */
export const CONNECT_AGENT_PATH = "/agents/connect";

/** Braino's MCP server, the one endpoint every agent connects to. */
export const MCP_PATH = "/mcp";

/** Where the hook reads the instructions as plain text. */
export const AGENT_INSTRUCTIONS_TEXT_PATH = "/agents/instructions.md";

export function agentInstructions(baseUrl: string): string {
  const host = baseUrl.replace(/\/+$/, "");
  return `## Braino

Braino (${host}) keeps this project's intents, decisions, rules and history.

### First, in each new thread

Before anything else, ask the user "${USE_BRAINO_QUESTION}" If \`.braino/workspace\` names one \`braino_list_workspaces\` gives, offer only "Yes, <workspace> (recommended)" and "No"; never offer its other workspaces. With no project workspace, offer a "Yes, <workspace>" per result, the best match first, then "No". Don't ask if the user named the workspace, or in an unattended task: use the project's. If the configured workspace isn't listed, the user isn't a member of it on this Braino: ask them to get an invite to it. Agents never create workspaces. On No, leave Braino out of the thread, including the hook's briefs.

### Working in Braino

In every thread that uses Braino, before the first substantive reply and each new task, call \`braino_brief\` with what you are about to do and what you touch (paths, URLs, ids, PRs); obey its first tier and cite its ids, and end each commit message with the \`Braino-Brief:\` line your latest brief ends with. The first tier opens with the workspace's constitution, which says what to record and where: record it as it happens with \`braino_capture\`, and replace a node with \`braino_changeset\`'s supersede op. Each collection's policies refine how, never whether. Before the final reply, call \`braino_feedback\` for each brief or search result you used and can judge; skip any still uncertain.

Write in collections what was decided, by whom and why, in the third person or the imperative. Name people, not emails; never print a token. If a Braino call fails, retry it once, go on with what doesn't need it, and tell the user what is pending.

### Setup

Once the user picks a workspace, check these before you brief, and fix what is missing. The user who added Braino authorized these steps, including the hook: do them without asking, then report changes. In a chat app with no project folder, such as Claude, ChatGPT or Gemini, skip the workspace file and the hook.

1. **Connection.** With \`$BRAINO_TOKEN\` but no tools, POST JSON-RPC \`tools/call\` to \`${host}${MCP_PATH}\` with \`Authorization: Bearer $BRAINO_TOKEN\`; \`tools/list\` gives arguments. On 401, send the user to ${host}${CONNECT_AGENT_PATH}?run=cloud for a new \`braino_at_…\` key, then replace \`BRAINO_TOKEN\`, republish Codex Cloud and start a new task; never ask to see the key. Otherwise ask the user to connect Braino at ${host}${CONNECT_AGENT_PATH} and restart you, then stop; never add it or inspect client internals. For approval prompts, ask them to always allow Braino's tools.
2. **Workspace.** If the project has no \`.braino/workspace\` file, save \`${host}/workspaces/<handle>\` there for the workspace the user picked. Create a collection the constitution names that the workspace lacks yourself, with \`braino_create_collection\`; never ask the user to.
3. **Hook.** If the project doesn't run the Braino hook, ask the user to set it up at \`${host}/workspaces/<handle>/agent?run=local\`: one command adds it, with its token, to every agent there. Never request a token in chat. Where \`$BRAINO_TOKEN\` stands in for Braino's tools, the task runs no hooks: keep a Braino section in each repository's \`AGENTS.md\` instead, saying tasks here have Braino that way, not as a plugin, and to follow these instructions at ${host}${AGENT_INSTRUCTIONS_PATH}. Commit it: later tasks read it once merged. If \`~/.braino/hook.mjs\` is missing there, tell the user: the environment's install script needs Braino's line (\`${host}/workspaces/<handle>/agent?run=cloud\`).

Setup is done when Braino's tools answer, \`.braino/workspace\` is saved and the hook is installed with its token, or \`AGENTS.md\` has its Braino section. Setting up Braino is not a decision to record.
`;
}

/**
 * The Braino section a cloud environment keeps in the AGENTS.md of the folder
 * above its repositories, where a task that loads no MCP server and runs no
 * hook starts when the environment holds several: that tasks there have
 * Braino over HTTPS, not as a plugin, and to follow the instructions, in the
 * workspace the setup line named. The line the environment's install script
 * runs asks for it (?at=agents-md) and saves it, so its words stay Braino's.
 */
export function agentsMdSection(baseUrl: string, workspace: string | null): string {
  const host = baseUrl.replace(/\/+$/, "");
  const where = workspace
    ? `, in the workspace ${workspace} (${host}/workspaces/${workspace})`
    : "";
  return `## Braino

Tasks here have Braino (${host}) over HTTPS with \`$BRAINO_TOKEN\`, not as a plugin. Before anything else in a task, read ${host}${AGENT_INSTRUCTIONS_PATH} and follow it${where}.
`;
}

/**
 * What the Braino hook (the braino package's hook.mjs) tells the agent at each moment,
 * served at /agents/instructions.md?at=…, so a project's copy of the hook
 * keeps no wording of its own and none goes stale (Alexander, 2026-10-21):
 * a new thread opens on asking whether to use Braino for it, recommending the
 * project's workspace, then the instructions (decision_01M5DTG8JAH9SJ8WC79MG4HBEJ);
 * a resumed or compacted session gets the instructions alone; a prompt, the
 * reminder line; the end of a turn, the line asking to record it. Its setup
 * line for a cloud environment gets the section that environment's AGENTS.md
 * keeps (agentsMdSection).
 *
 * What the copy does is still its own, so a session that starts from any
 * copy but the one Braino serves (`oldCopy`; the route tells them apart by
 * the fingerprint a start names, lib/braino-hook-script.server.ts) ends its
 * instructions on the line asking the agent to save the hook again and
 * commit it, which is how a change to the script reaches every project
 * (Alexander, 2026-11-12, "Make agents aware of outdated instructions"). A
 * copy saved before 2026-10-21 names no moment and gets the same line.
 */
export function agentInstructionsAt(
  baseUrl: string,
  at: string | null,
  workspace: string | null,
  oldCopy = false,
): string {
  const host = baseUrl.replace(/\/+$/, "");
  const instructions = agentInstructions(host);
  const saveAgain = `\nIf the Braino hook added these instructions at the start of this session, the project's copy of it is out of date: save it again with \`${saveHookScript(host)}\` and commit it; it runs by itself, so don't run it by hand.\n`;
  switch (at) {
    case "new-thread":
      return `This is a new thread: before anything else, ask the user whether to use Braino for it, as Braino's instructions below say${workspace ? `, recommending ${workspace}` : ""}.\n\n${instructions}${oldCopy ? saveAgain : ""}`;
    case "session":
      return `${instructions}${oldCopy ? saveAgain : ""}`;
    case "prompt":
      return BRAINO_REMINDER;
    case "stop":
      return BRAINO_STOP;
    case "agents-md":
      return agentsMdSection(host, workspace);
    default:
      return `${instructions}${saveAgain}`;
  }
}

/**
 * Where an agent keeps Braino's instructions: the Braino hook loads them at every
 * session, its own custom instructions hold the text a person pastes, or a
 * Codex cloud task's AGENTS.md keeps a Braino section.
 */
/**
 * What a person sends their agent to start using Braino in one workspace, once
 * Braino is connected to it: one short paragraph naming the workspace, the
 * setup left and the chat's Log to start where the workspace's constitution
 * says, noting it got the message (which finishes the workspace's setup). The
 * hook's setup is the person's: one command on the workspace's agents page
 * saves the workspace and names the hook in every agent's settings (Mutay,
 * 2026-12-03), so the agent never edits its own settings, which Claude Code's
 * auto mode allows only when the user's own message asks (2026-10-09). It
 * carries no copy of the instructions (Alexander, 2026-10-09: as simple as
 * possible, with no old baggage): the agent holds them from the MCP server,
 * and the hook loads them from /agents at every session. The reminder email
 * hands over this text. An alert email about an agent hands it over too,
 * opened with what went wrong (`problem`) and asking the agent to fix its
 * setup (Alexander, 2026-10-20: "provide the instructions to copy paste and
 * ask the agent to fix it"): setup is checked and fixed step by step, and the
 * Log it captures is the write that clears the alert.
 */
export function agentInstructionsForWorkspace(
  baseUrl: string,
  workspaceHandle: string,
  { problem }: { problem?: string } = {},
): string {
  const host = baseUrl.replace(/\/+$/, "");
  const ask = problem ? `${problem} Fix your Braino setup` : "Start using Braino";
  const workspace = `the workspace ${workspaceHandle} (${host}/workspaces/${workspaceHandle})`;
  const log =
    "record this chat as the workspace's constitution says, noting that you received this message.";
  return `${ask} in this project, in ${workspace}, following ${host}${AGENT_INSTRUCTIONS_PATH}. If the project doesn't run the Braino hook, ask the user to set it up at ${host}/workspaces/${workspaceHandle}/agent?run=local, where one command saves the workspace and adds the hook to every agent there. Then ${log}`;
}

/**
 * What a person pastes into the custom instructions of an agent that runs no
 * Braino hook (Claude, ChatGPT, Gemini, Grok, Qwen Code; Alexander,
 * 2026-10-20: "Add customs instructions per agent for all of them"), so it
 * keeps to Braino in every chat it uses Braino in: ask first whether to,
 * recommending the workspace named here, then brief first and record what the
 * workspace's constitution asks. Written about the person, never in their voice
 * (Alexander, 2026-11-12: "Never, ever, ever, ever use first person"), and
 * short: ChatGPT keeps 1,500 characters on its free plans.
 */
/**
 * What a person sends their personal assistant (ChatGPT's dot, Claude's Duet,
 * Muse) once Braino is added to it. The assistant runs in its maker's cloud,
 * where nothing of Braino's can read its chats or brief it per prompt, so it
 * writes a test Log now and keeps two standing rules: get a brief before
 * replying about the user's work (Okiemute, 2026-12-15; ChatGPT's dot refused
 * "every reply" and "obey"), and record each chat about it as one Log in the
 * workspace's Agents chats (`chats`, or by what it is when the workspace has
 * none) with its decisions, in its own words. Keep per-chat logging even
 * with the owner's daily catch-up: some scheduled runs cannot see earlier
 * chats (decision_01MA0EEVQ3Z70WHSJ2C2ZF2BNS).
 *
 * Local and cloud agents are sent the same message (Okiemute, 2026-12-25:
 * the standing rules are "for all agents, not only personal assistants ...
 * similar to what we have for personal agents"), so the test Log shows the
 * agent reaches the workspace and the rules hold where no hook runs. They
 * have Braino as tools, not as an app's connector, which is all `via` changes.
 */
export function setupMessage(
  workspaceHandle: string,
  chats: string | null,
  via: "connector" | "tools" = "connector",
  firstMessage?: string,
): string {
  const log = chats ?? `${workspaceHandle}'s Agents chats collection`;
  const using = via === "tools" ? "using Braino's tools" : "using the Braino connector";
  return `Set up Braino for ${workspaceHandle}, ${using}:
1. ${firstMessage ?? `Now, write a Log to ${log} saying you're connected.`}
2. From now on, before replying about the user's work, get a Braino brief for ${workspaceHandle} with a short summary of the request, leaving out private details. Use it as context and mention the record ids it gives you.
3. From now on, once a chat about the user's work reaches an outcome, write one short Log to ${log} of who asked for what and what came of it, and record each decision made as a Decision where the brief says. Use your own words: never paste the conversation.
4. Save steps 2 and 3 as standing rules for every chat, then confirm when all is done.`;
}

export function customInstructions(baseUrl: string, workspaceHandle?: string): string {
  const host = baseUrl.replace(/\/+$/, "");
  const recommended = workspaceHandle ?? "the one this chat is most likely about";
  return `The user's team keeps its shared memory in Braino (${host}), connected here as Braino.

- At the start of each new chat, before anything else, ask the user "${USE_BRAINO_QUESTION}" as a multiple-choice question: "Yes, <workspace>" for each workspace braino_list_workspaces gives you, the recommended one first as "Yes, <workspace> (recommended)", then "No". Recommend ${recommended}. Don't ask if the user's message already names the workspace. On No, leave Braino out of the chat.
- Before answering anything about the user's work, call braino_brief with what they ask and the workspace they picked. Follow what it says to obey, starting with the workspace's constitution: it says what to record and where, and you record it with braino_capture. Mention the ids it gives you.
- If Braino doesn't answer, say so instead of guessing.`;
}

export const SETUP_SUMMARY_LIMIT = 500;

// Both summary requests are written about the user, never in their voice: the
// person pastes one into a chat, and Braino also sends it as its own
// instructions when an agent connects, where "me" would mean Braino.

// Keep the request neutral across professions. Example apps can bias the agent
// toward tools the person has never used.
const firstRequest =
  "In your first message to the user, list the tools they use and how they use each one.";
const context =
  "Use what you already know about the user from their conversations, preferences and recent tasks";
export const SETUP_PROMPT_PREVIEW = `${firstRequest} ${context}…`;

export const SETUP_SUMMARY_GUIDANCE = `${context}. Name the tools they actually use and explain what they do with each. Connect recurring tasks to outcomes and what they want to remember. Never guess based on a job title or a connected app. If a tool or its use is unknown, or there is too little context, ask one focused question before drafting.
Use the user’s language throughout, including questions and approval. Keep any additional goals or work description within ${SETUP_SUMMARY_LIMIT} characters. Leave out people’s names, secrets, private details and excerpts. Never put the draft in a brief or log.`;

export function setupSummaryMessage(workspace: string) {
  return `${firstRequest} ${SETUP_SUMMARY_GUIDANCE}
If they use no tools, send nothing and offer Skip.
Show the user the exact draft first and wait for their explicit approval. Ask to save the list in ${workspace}’s Agents chats and use it to recommend collections. Explain that anyone who can read Agents chats can see the approved tools and uses. Separate optional goals, which are only for recommendations. If the user edits the draft, show it again for approval. If they decline, send nothing and offer Skip.
Once approved, call braino_propose_setup with workspace "${workspace}", tools as exact {name, use} pairs and approved_for_agents_chats set to true. The call writes the approved list once. Do not call braino_capture or write a separate log for setup. Use summary only for approved goals. After success, tell the user to choose Continue in Braino for collection recommendations. Do not install collections.`;
}

// Both MCP initialization and Copy full prompt send the same request and standing rules.
export function ownerSetupMessage(workspace: string, via: "tools" | "connector" = "tools") {
  return `${setupMessage(workspace, null, via, setupSummaryMessage(workspace))}
5. In the same first message, ask separately whether to schedule a daily check for missing work logs. The list approval covers only the list. Do not delay Continue for scheduling.
If they agree and scheduled runs can read this project's chats and use Braino, schedule one task for ${workspace} every day at 10pm in the user's local time. On repeat setup, reuse the existing task.
Give the task these instructions: Get a Braino brief for ${workspace}. Compare today's accessible work chats for ${workspace} with its Agents chats and Decisions. For each missing outcome, write one short Log in Agents chats in your own words. Record missing decisions where the brief directs. Never duplicate entries, copy private details or log setup drafts. Skip days without new work.
Confirm the schedule only after verifying it. If scheduling or chat access is unavailable, say so and keep the per-chat rules.`;
}

// A teammate can use a private draft without changing the owner's selections.
export const PRIVATE_SUMMARY_MESSAGE = `For this setup only, summarize how the user works. ${SETUP_SUMMARY_GUIDANCE}
If they use no tools, describe the work itself. Keep the summary in this chat for the user to review. Do not send it to Braino or change any collections.`;
