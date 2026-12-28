import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BRAINO_REMINDER,
  USE_BRAINO_QUESTION,
  agentInstructions,
  agentInstructionsAt,
  agentInstructionsForWorkspace,
  customInstructions,
  setupMessage,
  setupSummaryMessage,
} from "../agent-instructions";
import { expectConstitutionLed } from "./constitution-led";
import { firstPersonLines } from "./first-person";

const text = agentInstructions("https://braino.test");

function position(needle: string): number {
  const at = text.indexOf(needle);
  expect(at, needle).toBeGreaterThan(-1);
  return at;
}

it("elicits a personal workflow without seeding a particular job or tool", () => {
  const message = setupSummaryMessage("acme");
  expect(message).toContain("what you already know about the user");
  expect(message).toContain("Name the tools they actually use");
  expect(message).toContain("what they do with each");
  expect(message).toContain("what they want to remember");
  expect(message).toContain("ask one focused question");
  expect(message).toContain("If a tool or its use is unknown");
  expect(message).toContain("Use the user’s language throughout");
  expect(message).toContain("If they use no tools");
  expect(message).toContain("Never guess");
  expect(message).toContain("500 characters");
  expect(message).toContain("Never put the draft in a brief or log");
  expect(message).not.toMatch(/Slack|GitHub|Codex|Notion|pull requests/i);
});

it("asks for explicit approval of the exact setup text without a paste step", () => {
  const message = setupSummaryMessage("acme");
  expect(message).toContain("Leave out people’s names, secrets, private details and excerpts");
  expect(message).toContain(
    "Show the user the exact draft first and wait for their explicit approval",
  );
  expect(message).toContain('braino_propose_setup with workspace "acme"');
  expect(message).toContain("Agents chats");
  expect(message).toContain("approved_for_agents_chats");
  expect(message).toContain("recommend collections");
  expect(message).toContain("Do not call braino_capture");
  expect(message).toContain("If they use no tools, send nothing and offer Skip");
  expect(message).not.toContain("send an empty array");
  expect(message).not.toContain("paste");
  expect(message).toContain("first message");
  expect(message).toContain("tools");
  expect(message).toContain("name");
  expect(message).toContain("use");
});

describe("agentInstructions", () => {
  // Alexander, 2026-10-07: with the Braino hook, the project forgets about
  // AGENTS.md. The hook loads these instructions from Braino at the start of
  // every session, so no copy is kept in the project, and none goes stale:
  // no markers, no version.
  it("is plain instructions with no markers or version, since no project keeps a copy", () => {
    expect(text.startsWith("## Braino\n")).toBe(true);
    expect(text.trimEnd().endsWith("-->")).toBe(false);
    expect(text).not.toMatch(/<!-- braino:begin v/);
    expect(text).not.toMatch(/\bversion\b/);
  });

  // Alexander, 2026-10-09: two agents in a row stalled while adding Braino to
  // themselves (one in a chat with no folder, one in the Claude app's chat
  // running `claude mcp add`, which reaches Claude Code and not the chat), so
  // the person connects Braino first, as /agents/connect shows, and invites the
  // agent after. An agent without the tools asks for that and stops; it never
  // adds the server itself (which 2026-10-07 had it do).
  it("has the agent ask the user to connect Braino as /agents/connect shows, never adding it itself", () => {
    const step = text.slice(position("1. **Connection.**"), position("2. **Workspace.**"));
    expect(step).toContain(
      "Otherwise ask the user to connect Braino at https://braino.test/agents/connect and restart you, then stop",
    );
    expect(step).toContain("For approval prompts, ask them to always allow Braino's tools.");
    expect(step).not.toContain("to yourself");
    expect(text).not.toContain("add Braino");
    expect(text).not.toContain("claude mcp add");
    expect(text).not.toContain("Never set it up or sign in for them.");
  });

  // Alexander, 2026-10-09: a person sent the "Start using Braino" message to a
  // chat with no project folder. The agent had nowhere to save
  // .braino/workspace or the hook, and ended with a table of four things it was
  // waiting on. Alexander, 2026-10-20 (decision_01M5CK5X32FPFQ2FGPA0FVJCWZ):
  // chat apps are agents Braino guides too, keeping to Braino through their custom
  // instructions, so such a chat skips what needs a folder or a hook and gets
  // on with the work instead of stopping.
  it("has a chat with no project folder skip the workspace file and the hook, not stop", () => {
    const setup = text.slice(position("### Setup"), position("1. **Connection.**"));
    expect(setup).toContain(
      "In a chat app with no project folder, such as Claude, ChatGPT or Gemini, skip the workspace file and the hook.",
    );
    expect(setup).not.toContain("and stop");
    expect(setup).not.toContain("Claude Code, Codex or Gemini CLI");
  });

  // Alexander, 2026-10-20: "whenever a new thread starts, the agent asks the
  // user: Would you like to use Braino for this thread? A project is already
  // bound to one workspace, so it offers that workspace and No; only a chat
  // with no project binding needs a workspace chooser.
  it("keeps a project on its configured workspace instead of offering unrelated workspaces", () => {
    expect(USE_BRAINO_QUESTION).toBe("Would you like to use Braino for this thread?");
    const ask = text.slice(
      position("### First, in each new thread"),
      position("### Working in Braino"),
    );
    expect(ask).toContain(
      'Before anything else, ask the user "Would you like to use Braino for this thread?" If `.braino/workspace` names one `braino_list_workspaces` gives, offer only "Yes, <workspace> (recommended)" and "No"; never offer its other workspaces.',
    );
    expect(ask).toContain(
      'With no project workspace, offer a "Yes, <workspace>" per result, the best match first, then "No".',
    );
    expect(ask).toContain("On No, leave Braino out of the thread, including the hook's briefs.");
  });

  // Alexander, 2026-10-08 (decision_01M4ER9B3KXN0SFJ307F0YKHKM): a Codex agent
  // given the workspace by name was still told to ask which to use.
  it("doesn't ask when the user named the workspace, and saves the one picked where the project has none", () => {
    const ask = text.slice(
      position("### First, in each new thread"),
      position("### Working in Braino"),
    );
    expect(ask).toContain("Don't ask if the user named the workspace");
    // Alexander, 2026-11-04: Copilot's and Cursor's cloud agents run the Braino
    // hook, and no one answers a cloud task as it runs.
    expect(ask).toContain("or in an unattended task: use the project's.");
    // No workspace (sign-up creates none, decision_01M4GF757E9T2X902JZKYG0DKG):
    // a link to create one, or the invite a teammate sent.
    // This Braino serves one workspace, made at setup: a person not in it
    // gets an invite from an owner (hosted sends them to /new-workspace).
    expect(ask).toContain(
      "If the configured workspace isn't listed, the user isn't a member of it on this Braino: ask them to get an invite to it. Agents never create workspaces.",
    );
    expect(ask).not.toContain("personal");
    const step2 = text.slice(position("2. **Workspace.**"), position("3. **Hook.**"));
    expect(step2).toContain(
      "If the project has no `.braino/workspace` file, save `https://braino.test/workspaces/<handle>` there for the workspace the user picked.",
    );
    expect(text).not.toContain("One project = one workspace");
  });

  it("has the agent create the workspace's missing collections itself, not send the user to the site", () => {
    expect(text).toContain(
      "Create a collection the constitution names that the workspace lacks yourself, with `braino_create_collection`",
    );
    expect(text).toContain("never ask the user to.");
  });

  // Alexander, 2026-10-08: the instructions aren't backwards compatible; they
  // assume a new project. A project from the old onboarding (a collection block and
  // a `Braino workspace:` line in AGENTS.md, an older hook script) moves over
  // once, by a message its person sends its agent. AGENTS.md comes up only for
  // a cloud task that runs no hook (decision_01M5GAYJBEWHXWKXQAZ5XHP9BR).
  it("assumes a new project, with nothing from the old onboarding to clean up", () => {
    const step3 = text.slice(position("3. **Hook.**"));
    expect(step3).toContain("If the project doesn't run the Braino hook, ask the user");
    expect(text).not.toContain("Braino workspace:");
    expect(text.slice(0, position("3. **Hook.**"))).not.toContain("AGENTS.md");
    expect(text).not.toMatch(/\bolder\b/);
  });

  // Alexander, 2026-10-08 (decision_01M4ER9B3KXN0SFJ307F0YKHKM): a Codex agent
  // read "braino_brief before you act" as blocking setup, asked for a restart and
  // then dug through Codex's internals to avoid it, said "configured" without
  // checking, stalled on 504s, and recorded adopting Braino as a Decision.
  it("puts setup first and says when it is done", () => {
    const setup = text.slice(position("### Setup"), position("1. **Connection.**"));
    expect(setup).toContain(
      "Once the user picks a workspace, check these before you brief, and fix what is missing.",
    );
    expect(text.slice(position("3. **Hook.**"))).toContain(
      "Setup is done when Braino's tools answer, `.braino/workspace` is saved and the hook is installed with its token, or `AGENTS.md` has its Braino section. Setting up Braino is not a decision to record.",
    );
  });

  // Alexander, 2026-10-21, choosing to "Build the cloud key"
  // (decision_01M5GAYJBEWHXWKXQAZ5XHP9BR): a Codex cloud task loads no MCP
  // servers and runs no hooks. Its environment keeps a Braino key as
  // $BRAINO_TOKEN, so the agent calls Braino's tools over HTTPS with it, and the
  // repository's AGENTS.md, which every task reads, says to. Alexander,
  // 2026-11-26: a rejected cloud key left the agent saying only that the
  // credential needed updating, without the path that makes its replacement.
  it("has a cloud task with $BRAINO_TOKEN call Braino's tools over HTTPS, and keep its pointer in AGENTS.md", () => {
    const step = text.slice(position("1. **Connection.**"), position("2. **Workspace.**"));
    expect(step).toContain(
      "With `$BRAINO_TOKEN` but no tools, POST JSON-RPC `tools/call` to `https://braino.test/mcp` with `Authorization: Bearer $BRAINO_TOKEN`; `tools/list` gives arguments.",
    );
    expect(step).toContain(
      "On 401, send the user to https://braino.test/agents/connect?run=cloud for a new `braino_at_…` key, then replace `BRAINO_TOKEN`, republish Codex Cloud and start a new task; never ask to see the key.",
    );
    // Alexander, 2026-10-29: a new Codex cloud task asked "Got access to
    // Braino?" searched Codex's plugins, found none and said no. The section
    // says outright that tasks there have Braino over HTTPS, not as a plugin,
    // and reaches later tasks only once merged.
    expect(text.slice(position("3. **Hook.**"))).toContain(
      "Where `$BRAINO_TOKEN` stands in for Braino's tools, the task runs no hooks: keep a Braino section in each repository's `AGENTS.md` instead, saying tasks here have Braino that way, not as a plugin, and to follow these instructions at https://braino.test/agents. Commit it: later tasks read it once merged.",
    );
  });

  // Alexander, 2026-11-12, "Make agents aware of outdated instructions": a
  // cloud task runs no script that could name itself, so it checks the one
  // piece of its setup no agent can put there against these instructions,
  // which Braino serves fresh. The line its environment's install script
  // runs saves the hook outside the repositories, and a published
  // environment starts every task with it: no file, no line.
  it("has a cloud task tell the user when its environment's install script lacks Braino's line", () => {
    expect(text.slice(position("3. **Hook.**"), position("Setup is done"))).toContain(
      "Commit it: later tasks read it once merged. If `~/.braino/hook.mjs` is missing there, tell the user: the environment's install script needs Braino's line (`https://braino.test/workspaces/<handle>/agent?run=cloud`).\n",
    );
  });

  it("asks for a restart instead of working around it", () => {
    const step = text.slice(position("1. **Connection.**"), position("2. **Workspace.**"));
    expect(step).toContain("and restart you, then stop; never add it or inspect client internals.");
  });

  it("retries a failed Braino call once, then goes on and says what is pending", () => {
    expect(text.slice(0, position("### Setup"))).toContain(
      "If a Braino call fails, retry it once, go on with what doesn't need it, and tell the user what is pending.",
    );
  });

  // Alexander, 2026-10-21: "the instructions shouldn't make reference to it.
  // The Constitutions should." The brief's first tier opens with the
  // workspace's constitution, which says what to record and where; the
  // instructions say only how to record it. 2026-10-09: an agent spent
  // minutes finding how to replace a node, so the line names the op.
  it("leaves what to record, and where, to the workspace's constitution", () => {
    const work = text.slice(position("### Working in Braino"), position("### Setup"));
    expect(work).toContain(
      "The first tier opens with the workspace's constitution, which says what to record and where: record it as it happens with `braino_capture`, and replace a node with `braino_changeset`'s supersede op.",
    );
    expect(work).toContain("Each collection's policies refine how, never whether.");
  });

  // Alexander, 2026-10-07 (decision_01M4BJN9097MW8Y8N0X38DGGAZ): say plainly
  // Hook tokens are credentials, so the person installs them from Braino's
  // authenticated page instead of exposing them through an MCP result: since
  // 2026-12-03 (Mutay), the one command on the workspace's agents page, which
  // makes the computer's token and adds the hook.
  it("keeps hook-token installation with the user", () => {
    const setup = text.slice(position("### Setup"), position("1. **Connection.**"));
    expect(setup).toContain(
      "The user who added Braino authorized these steps, including the hook: do them without asking, then report changes.",
    );
    expect(text).not.toContain("all your projects");
    const step3 = text.slice(position("3. **Hook.**"));
    expect(step3).toContain(
      "ask the user to set it up at `https://braino.test/workspaces/<handle>/agent?run=local`: one command adds it, with its token, to every agent there. Never request a token in chat.",
    );
    expect(step3).not.toContain("braino_hook_token");
    expect(text).not.toContain("owner");
  });

  // 2026-10-09: two of an agent's six refusals by Claude Code's auto mode on
  // its first connection came from data that served no purpose: a person's
  // email in its Log, and a token it printed while checking its config.
  it("names people by name, never by email, and never prints a token", () => {
    expect(text.slice(0, position("### Setup"))).toContain(
      "Name people, not emails; never print a token.",
    );
  });

  // Alexander, 2026-10-02: agents drift from instructions read once a
  // session, so the Braino hook adds a one-line reminder before every prompt.
  // An agent without the hook keeps to Braino through its custom instructions,
  // which it reads every chat (customInstructions), so the block doesn't ask
  // it to recall the line itself.
  it("leaves the reminder before every reply to the Braino hook", () => {
    expect(text).not.toContain("Before every reply, recall");
    expect(text).not.toContain(BRAINO_REMINDER);
    expect(text).not.toContain("Where the client has hooks");
  });

  // Alexander, 2026-10-20: each thread says whether it uses Braino, so the
  // hook's line holds only in a thread the user chose Braino for.
  it("has the reminder hold only in a thread the user chose Braino for", () => {
    expect(BRAINO_REMINDER).toBe(
      "Braino, if the user chose it for this thread: braino_brief before you act, and record what the workspace's constitution asks as it happens.",
    );
  });

  // Alexander, 2026-10-02 (decision_01M3YYQ1JRBS04Z99KEP869F26): duty 1 is one
  // call of braino_brief with what the agent is about to do and what it touches,
  // not a search per collection; the agent obeys the brief's first tier and cites it.
  it("has the agent brief itself with braino_brief before it acts", () => {
    const duty = text.slice(position("### Working in Braino"), position("### Setup"));
    expect(duty).toContain("call `braino_brief` with what you are about to do and what you touch");
    expect(duty).toContain("obey its first tier and cite its ids");
    expect(text).not.toContain("braino_search");
    expect(BRAINO_REMINDER).toContain("braino_brief before you act");
  });

  it("submits feedback before the final reply only for results the agent used and can judge", () => {
    const duty = text.slice(position("### Working in Braino"), position("### Setup"));
    expect(duty).toContain(
      "Before the final reply, call `braino_feedback` for each brief or search result you used and can judge; skip any still uncertain.",
    );
  });

  // Alexander, 2026-10-29, "Spot agents committing without Braino": each commit
  // made after a brief carries its link, which the hook stamps and an agent
  // with no hook copies from the brief.
  it("has the agent end each commit message with its latest brief's Braino-Brief line", () => {
    const duty = text.slice(position("### Working in Braino"), position("### Setup"));
    expect(duty).toContain(
      "end each commit message with the `Braino-Brief:` line your latest brief ends with",
    );
  });

  it("names no collection, and sends the agent to the constitution", () => {
    expectConstitutionLed(text);
    expectConstitutionLed(BRAINO_REMINDER);
  });

  // Alexander, 2026-09-30: an agent with the collection connector skipped every duty
  // because the repo's CLAUDE.md lacked this block (it sat in AGENTS.md on an
  // unmerged PR) and the connector's copy read as setup to run only when asked.
  // The work leads and holds without a repo copy; setup follows it.
  // Alexander, 2026-10-20: the question whether to use Braino for the thread
  // comes before both, and the work holds in each thread that says Yes.
  it("asks first, then says how to work in every thread that uses Braino, then setup", () => {
    expect(position("### First, in each new thread")).toBeLessThan(
      position("### Working in Braino"),
    );
    expect(position("### Working in Braino")).toBeLessThan(position("### Setup"));
    expect(text).toContain("In every thread that uses Braino, before the first substantive reply");
    expect(text).not.toContain("lacks this block");
  });

  // Alexander, 2026-09-30: the page's box wraps the block to its own width, so
  // a line break inside a paragraph or list item left the text in a narrow
  // column of a wide box. Lines break only between blocks.
  it("keeps each paragraph and list item on one line", () => {
    const lines = text.split("\n");
    const continued = lines.filter(
      (line, i) => i > 0 && line !== "" && lines[i - 1] !== "" && !/^(#|- |\d+\. |<!--)/.test(line),
    );
    expect(continued).toEqual([]);
  });

  // Claude Code keeps only the first 4096 characters of an MCP server's
  // instructions, and the hosted server sends this block whole. Alexander,
  // 2026-10-06: shorter and simpler, once setup moved to the website. The
  // question each new thread opens on (2026-10-20) took the room from 3,200
  // to 3,500, still more than 500 under; the one-line Log with its example
  // (2026-10-21) to 3,800, still almost 300 under; what a cloud task tells
  // the user about its environment's install script (2026-11-12) took the
  // remaining room; later recovery steps keep the same 3,950 ceiling.
  it("fits whole in the instructions an MCP client keeps, with room to spare", () => {
    expect(agentInstructions("https://braino.dev").length).toBeLessThanOrEqual(3950);
  });

  // Alexander, 2026-09-30: one template for every place Braino instructs an
  // agent. It stands alone, with no second protocol document behind it.
  it("stands alone: no link to another protocol document", () => {
    expect(text).not.toMatch(/protocol/i);
  });

  // Alexander, 2026-09-30: agents keep their own voice in replies; the
  // instructions no longer tell them to avoid the first person.
  it("leaves the agent's voice alone and obeys the rule itself", () => {
    expect(text).not.toMatch(/first person/i);
    expect(firstPersonLines(text)).toEqual([]);
  });
});

// Alexander, 2026-10-21: the hook takes what it tells the agent from Braino, so
// a change of wording never needs a project to save the hook again. Braino
// serves each moment's text at /agents/instructions.md?at=…
describe("agentInstructionsAt", () => {
  const instructions = agentInstructions("https://braino.test");

  it("opens a new thread on asking first, recommending the project's workspace, then the instructions", () => {
    expect(agentInstructionsAt("https://braino.test/", "new-thread", "acme")).toBe(
      `This is a new thread: before anything else, ask the user whether to use Braino for it, as Braino's instructions below say, recommending acme.\n\n${instructions}`,
    );
    expect(agentInstructionsAt("https://braino.test", "new-thread", null)).toBe(
      `This is a new thread: before anything else, ask the user whether to use Braino for it, as Braino's instructions below say.\n\n${instructions}`,
    );
  });

  it("gives a resumed session the instructions alone, and a prompt the reminder line", () => {
    expect(agentInstructionsAt("https://braino.test", "session", "acme")).toBe(instructions);
    expect(agentInstructionsAt("https://braino.test", "prompt", "acme")).toBe(BRAINO_REMINDER);
  });

  // Alexander, 2026-11-12, "Stop Codex Cloud tasks skipping Braino": a Codex
  // Cloud task started in the folder above its repository read no AGENTS.md
  // of it, so it never learned it had Braino. The setup line leaves this
  // section in that folder's AGENTS.md, in Braino's words, like the rest.
  it("gives a cloud environment's AGENTS.md its Braino section, naming the workspace when it has one", () => {
    expect(agentInstructionsAt("https://braino.test/", "agents-md", "acme")).toBe(
      "## Braino\n\nTasks here have Braino (https://braino.test) over HTTPS with `$BRAINO_TOKEN`, not as a plugin. Before anything else in a task, read https://braino.test/agents and follow it, in the workspace acme (https://braino.test/workspaces/acme).\n",
    );
    expect(agentInstructionsAt("https://braino.test", "agents-md", null)).toBe(
      "## Braino\n\nTasks here have Braino (https://braino.test) over HTTPS with `$BRAINO_TOKEN`, not as a plugin. Before anything else in a task, read https://braino.test/agents and follow it.\n",
    );
  });

  // Alexander, 2026-11-12, "Make agents aware of outdated instructions": a
  // session that starts from any copy of the hook but the one Braino serves
  // ends its instructions on the line asking the agent to save it again, and
  // to commit it, so every clone and every cloud task gets it. A copy saved
  // before 2026-10-21 names no moment, and gets the same line.
  it("asks the agent of an old copy of the hook to save it again, at a session's start", () => {
    const saveAgain =
      "\nIf the Braino hook added these instructions at the start of this session, the project's copy of it is out of date: save it again with `mkdir -p .braino && curl -fsSL https://braino.test/agents/braino-hook.mjs -o .braino/hook.mjs` and commit it; it runs by itself, so don't run it by hand.\n";
    expect(agentInstructionsAt("https://braino.test", "new-thread", "acme", true)).toBe(
      `${agentInstructionsAt("https://braino.test", "new-thread", "acme")}${saveAgain}`,
    );
    expect(agentInstructionsAt("https://braino.test", "session", null, true)).toBe(
      `${instructions}${saveAgain}`,
    );
    expect(agentInstructionsAt("https://braino.test", null, null)).toBe(
      `${instructions}${saveAgain}`,
    );
    // Only a session's start says so: a prompt keeps to its one line.
    expect(agentInstructionsAt("https://braino.test", "prompt", "acme", true)).toBe(
      BRAINO_REMINDER,
    );
    expect(agentInstructionsAt("https://braino.test", "agents-md", null, true)).not.toContain(
      "out of date",
    );
  });
});

describe("agentInstructionsForWorkspace", () => {
  const invite = agentInstructionsForWorkspace("https://braino.test/", "acme");

  // Alexander, 2026-10-01: inviting an agent from a workspace names the
  // workspace, and asks the agent to note in its chat's Log that it got the
  // instructions, which finishes the workspace's onboarding step.
  it("asks the agent to start using Braino in the named workspace", () => {
    expect(invite).toContain(
      "Start using Braino in this project, in the workspace acme (https://braino.test/workspaces/acme),",
    );
  });

  // One Log per chat (decision_01M4ER9B3KXN0SFJ307F0YKHKM): the note is the
  // chat's Log, not a second one, kept where the constitution says
  // (Alexander, 2026-10-21: the instructions name no collection).
  it("asks the agent to record the chat as the constitution says, noting it got the message", () => {
    expect(invite).toContain(
      "record this chat as the workspace's constitution says, noting that you received this message",
    );
    expectConstitutionLed(invite);
  });

  // Alexander, 2026-10-09: "as simple as possible", with no old baggage. The
  // person connected Braino before sending it, so the agent already holds the
  // instructions from the MCP server, and the hook loads them from /agents
  // at every session: the invite names what setup is left and where the
  // instructions are, and carries no copy of them.
  it("is one short paragraph naming the setup left, with the instructions on /agents", () => {
    expect(invite.trim().split("\n")).toHaveLength(1);
    expect(invite.length).toBeLessThan(600);
    expect(invite).toContain("following https://braino.test/agents.");
    // 2026-10-09: Claude Code's auto mode refused an agent's edits to
    // .claude/settings.json twice, so the hook's setup is the person's: one
    // command, on the workspace's agents page (Mutay, 2026-12-03).
    expect(invite).toContain(
      "If the project doesn't run the Braino hook, ask the user to set it up at https://braino.test/workspaces/acme/agent?run=local, where one command saves the workspace and adds the hook to every agent there.",
    );
    expect(invite).not.toContain("braino_hook_token");
    expect(invite).not.toContain(".claude/settings.json");
    expect(invite).not.toContain("## Braino");
    expect(invite).not.toContain("### Setup");
    expect(invite).not.toContain("MCP server");
    expect(invite).not.toContain("/agents/connect");
    expect(invite).not.toContain("authorized");
    expect(invite).not.toContain("Claude Code");
  });

  it("stays out of the first person", () => {
    expect(firstPersonLines(invite)).toEqual([]);
  });

  // Alexander, 2026-10-20: an alert email should "provide the instructions to
  // copy paste and ask the agent to fix it". Setup is checked and fixed step
  // by step, so fixing it is the same message, opened with what went wrong.
  it("asks the agent to fix its setup, after what went wrong, for an alert", () => {
    const fix = agentInstructionsForWorkspace("https://braino.test/", "acme", {
      problem: "Braino's alert: you went quiet.",
    });
    expect(fix).toBe(
      invite.replace(
        "Start using Braino in this project",
        "Braino's alert: you went quiet. Fix your Braino setup in this project",
      ),
    );
  });
});

describe("customInstructions", () => {
  const withWorkspace = customInstructions("https://braino.test/", "acme");
  const withoutWorkspace = customInstructions("https://braino.test");

  // Alexander, 2026-10-20: "Add customs instructions per agent for all of
  // them." What a person pastes into an agent that runs no hook, so it keeps
  // to Braino in every chat: brief first, then record what the workspace's
  // constitution asks, where it says (Alexander, 2026-10-21).
  it("has the agent brief first and record what the constitution asks", () => {
    expect(withWorkspace).toContain(
      "The user's team keeps its shared memory in Braino (https://braino.test), connected here as Braino.",
    );
    expect(withWorkspace).toContain(
      "Before answering anything about the user's work, call braino_brief with what they ask and the workspace they picked.",
    );
    expect(withWorkspace).toContain(
      "Follow what it says to obey, starting with the workspace's constitution: it says what to record and where, and you record it with braino_capture.",
    );
    expectConstitutionLed(withWorkspace);
    expect(withWorkspace).toContain("If Braino doesn't answer, say so instead of guessing.");
  });

  // Alexander, 2026-10-20: every new thread starts on "Would you like to use
  // Braino for this thread?", a Yes per workspace, the recommended first, then
  // No. A chat has no .braino/workspace to read, so the text names the one to
  // recommend, or has the agent pick the one the chat is about.
  it("has the agent ask at the start of each chat whether to use Braino, recommending the named workspace", () => {
    expect(withWorkspace).toContain(
      'At the start of each new chat, before anything else, ask the user "Would you like to use Braino for this thread?" as a multiple-choice question: "Yes, <workspace>" for each workspace braino_list_workspaces gives you, the recommended one first as "Yes, <workspace> (recommended)", then "No". Recommend acme.',
    );
    expect(withoutWorkspace).toContain("Recommend the one this chat is most likely about.");
    expect(withWorkspace).toContain(
      "Don't ask if the user's message already names the workspace. On No, leave Braino out of the chat.",
    );
    expect(withWorkspace).toContain(
      "call braino_brief with what they ask and the workspace they picked",
    );
    expect(withWorkspace).not.toContain("My Braino workspace is");
    expect(withoutWorkspace).not.toContain("which Braino workspace is mine");
  });

  // ChatGPT keeps 1,500 characters of custom instructions on its free plans.
  it("fits the smallest custom instructions an agent keeps", () => {
    expect(withWorkspace.length).toBeLessThanOrEqual(1500);
    expect(withoutWorkspace.length).toBeLessThanOrEqual(1500);
  });
});

// Mutay, 2026-12-14: a personal assistant (ChatGPT's dot, Claude's Duet, Muse)
// runs in its maker's cloud, where nothing of Braino's can read its chats, so
// one message sets it up: a test Log now, then standing rules for every chat.
describe("setupMessage", () => {
  const message = setupMessage("acme", "acme-agents-chats");

  it("has the assistant write a test Log now, to the workspace's Agents chats", () => {
    expect(message).toContain("Set up Braino for acme");
    expect(message).toContain("Now, write a Log to acme-agents-chats saying you're connected.");
  });

  // Okiemute, 2026-12-15: the dot should query Braino before every response.
  // ChatGPT runs no hook, so the setup message makes it a standing rule.
  // The dot refused "before every reply … follow what it says to obey": it
  // won't send private chats to a shared workspace or take orders from a brief.
  // It saved this, the custom instructions' own scope.
  it("has the assistant brief before replying about the user's work, as a standing rule", () => {
    expect(message).toContain(
      "From now on, before replying about the user's work, get a Braino brief for acme with a short summary of the request, leaving out private details.",
    );
    expect(message).toContain("Use it as context and mention the record ids it gives you.");
    expect(message).not.toMatch(/every reply|to obey/);
  });

  // Okiemute, 2026-12-16: tested in Claude, which refused the nightly task: a
  // scheduled run starts fresh and can't read the day's chats. So each chat
  // records itself, as the Agents chats policy asks: one Log per chat.
  it("has each chat write its own Log and Decisions, and schedules nothing", () => {
    expect(message).toContain(
      "From now on, once a chat about the user's work reaches an outcome, write one short Log to acme-agents-chats of who asked for what and what came of it",
    );
    expect(message).toContain("record each decision made as a Decision where the brief says");
    expect(message).toContain("Save steps 2 and 3 as standing rules for every chat");
    expect(message).not.toMatch(/schedule|night|10pm/i);
  });

  it("never copies the conversation into Braino", () => {
    expect(message).toContain("never paste the conversation");
  });

  // Okiemute, 2026-12-25: local and cloud agents get the same message; they
  // have Braino as tools, not as an app's connector.
  it("is the same message for a local or cloud agent, naming Braino's tools", () => {
    const forAgent = setupMessage("acme", "acme-agents-chats", "tools");
    expect(forAgent).toContain("Set up Braino for acme, using Braino's tools:");
    expect(forAgent.replace("using Braino's tools", "using the Braino connector")).toBe(message);
    expect(message).toContain("Set up Braino for acme, using the Braino connector:");
  });

  it("names the Agents chats collection by what it is when the workspace has none", () => {
    expect(setupMessage("acme", null)).toContain(
      "write a Log to acme's Agents chats collection saying you're connected.",
    );
  });
});
