import { WhereTheyRun } from "~/components/agent-runs";
import { ConnectionHeading, SetupActions, ToolListPrompt } from "~/components/setup-actions";
import { WaitForAgent } from "~/components/wait-for-agent";
import { ONBOARDING_RUNS, RUNS, type Run } from "~/lib/agent-runs";
import { memberSetup } from "~/lib/onboarding.server";
import { useRefreshOnRestore } from "~/lib/setup-navigation";
// Connecting a person's agents to a workspace (Mutay, 2026-12-02/03: "the
// way we connect agents seems too cumbersome … come up with a cleaner and
// simpler UX … without losing any functionality"). Onboarding offers a local
// agent or personal assistant. Cloud setup is available afterwards.
// Team or individual isn't asked: the workspace says it (hosted
// personal_use_workspaces). Each answer has one main action:
// - Local: `braino connect <workspace>` (the braino package) adds Braino, with its
//   hooks, to every agent on the computer, or Braino is added in one agent's
//   own settings.
//   In a personal workspace it is for every project; in a team's, for the
//   project it runs in, linked to the workspace in files the team commits,
//   so teammates who pull them only sign in.
// - Cloud: a repository is set up by a pull request Braino's GitHub App
//   opens (lib/connect-repository.server.ts), then the agents that can't sign
//   in in a browser get a key, which acts as the person who made it.
// - Personal assistant (Mutay, 2026-12-14): the apps (ChatGPT and its dot,
//   Claude and Duet, Gemini, Grok, Muse) run in their makers' clouds, where
//   no hook runs and nothing of Braino's reads their chats. Braino is added in
//   the app's settings, then one message has it write a test Log and schedule
//   standing rules: brief before replying, and record each chat as a Log.
// Local and cloud agents end with the same message (Okiemute, 2026-12-25).
// Below each, the person's agents signed in to Braino for the workspace,
// and the computers their hooks run on, updating by themselves.
//
//   /workspaces/<w>/agent                      the question: where they run
//   …?run=local | cloud | personal             the answer's page
//
// /agents/connect, which agents and Braino's pages send people to, brings
// them here, to their workspace's page.
//
// Ported from hosted Braino (BrainoInc/hosted-braino#2007, #2009, #2010,
// #2017; Meta Braino decision_01MA0V2KWYA2KMZ7GSQ05R4NP0). On this instance:
// a cloud repository is set up by the same `braino connect` command, run in
// it and committed, or by the pull request Braino opens when an owner connects
// the repository on the GitHub page (lib/connect-repository.server.ts;
// Okiemute, 2026-12-25); a cloud key
// is an Agent access token (it lasts a year); and "Connected so far" lists
// the agents signed in through OAuth and the agents the hook briefs
// (listConnectedAgents), not computers. Hosted's onboarding stepper stays there.

import { withClient } from "@braino/db";
import {
  HOOK_AGENTS,
  createMcpToken,
  getSingleWorkspaceState,
  isPersonalWorkspace,
  listConnectedAgents,
} from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, type LogoId, PageHeader, PageMain, PluginLogo } from "@braino/ui";
import { CheckCircle2, ExternalLink, KeyRound, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Form,
  Link,
  redirect,
  useFetcher,
  useLoaderData,
  useLocation,
  useRevalidator,
} from "react-router";
import { CopyButton } from "~/components/agent-instructions-block";
import {
  MCP_PATH,
  PRIVATE_SUMMARY_MESSAGE,
  customInstructions,
  setupMessage,
} from "~/lib/agent-instructions";
import { commitGateCommand } from "~/lib/braino-hook-install";
import { cn } from "~/lib/cn";
import { getCurrentUser } from "~/lib/current-user.server";
import { publicOrigin } from "~/lib/public-origin.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

/** The signed-in member and this instance's one workspace, or a redirect to sign in. */
async function member(request: Request, handle: string) {
  const user = await getCurrentUser(request);
  if (!user) {
    const here = new URL(request.url);
    throw redirect(`/?next=${encodeURIComponent(`${here.pathname}${here.search}`)}`);
  }
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw redirect("/");
  if (state.workspace.handle !== handle) {
    // This instance serves one workspace: an old or mistyped handle leads to it.
    const here = new URL(request.url);
    throw redirect(`/workspaces/${state.workspace.handle}/agent${here.search}`);
  }
  return { user, workspace: state.workspace };
}

export async function loader({
  request,
  params,
}: {
  request: Request;
  params: { workspaceHandle: string };
}) {
  const { user, workspace } = await member(request, params.workspaceHandle);
  const run = new URL(request.url).searchParams.get("run");
  const host = publicOrigin(request);
  const [personal, connected, chats, progress] = await withClient(
    async (client) =>
      [
        await isPersonalWorkspace(client, workspace.id),
        await listConnectedAgents(client, { workspaceId: workspace.id, userId: user.id }),
        (
          await client.query<{ handle: string }>(
            `SELECT handle FROM collections
          WHERE workspace_id = $1 AND deleted_at IS NULL
            AND data->>'template_handle' = 'agents-chats'
          ORDER BY created_at LIMIT 1`,
            [workspace.id],
          )
        ).rows[0]?.handle ?? null,
        user.hasName && user.hasSecondFactor ? await memberSetup(client, workspace, user) : null,
      ] as const,
  );
  const settingUp = progress?.step === "connect";
  const runs = settingUp || progress?.agent ? ONBOARDING_RUNS : RUNS;
  // First-run owners get one prompt, shared with MCP initialization, below installation.
  const summary = progress?.agent?.joinedAs === "invitee" ? PRIVATE_SUMMARY_MESSAGE : null;
  const prompt = (via: "tools" | "connector") =>
    settingUp || progress?.reader ? null : setupMessage(workspace.handle, chats, via);
  return {
    handle: workspace.handle,
    team: !personal,
    view: progress?.agent,
    settingUp,
    connection: progress?.connection,
    summary,
    runs,
    run: runs.find((r) => r === run) ?? null,
    host,
    mcp: `${host}${MCP_PATH}`,
    // What an app, which runs no hook, keeps in its custom instructions.
    instructions: customInstructions(host, workspace.handle),
    // What a personal assistant is sent to set itself up.
    setup: [prompt("connector"), run === "personal" ? summary : null].filter(Boolean).join("\n\n"),
    // The same message for a local or cloud agent, which has Braino as tools.
    // A reader's agent can't write the Log it asks for, so a reader gets none.
    agentSetup: prompt("tools"),
    reader: progress?.reader,
    agents: connected.agents,
    computers: connected.computers,
    hooks: connected.hooks.map((hook) => ({
      agent: HOOK_AGENTS[hook.agent as keyof typeof HOOK_AGENTS] ?? hook.agent,
      briefedAt: hook.briefedAt,
    })),
  };
}

type ActionResult = { error: string } | { agent: "Copilot" | "Codex" | "Cursor"; key: string };

export async function action({
  request,
  params,
}: {
  request: Request;
  params: { workspaceHandle: string };
}): Promise<ActionResult> {
  const t = await requestTranslator(request);
  const { user, workspace } = await member(request, params.workspaceHandle);
  const form = await request.formData();
  if (String(form.get("intent") ?? "") === "cloud-key") {
    const asked = String(form.get("agent") ?? "");
    const agent = (["Copilot", "Codex", "Cursor"] as const).find((a) => a === asked);
    if (!agent) return { error: t("Pick the agent the key is for.") };
    const { accessToken } = await withClient((client) =>
      createMcpToken(client, {
        workspaceId: workspace.id,
        userId: user.id,
        label: `${agent} · ${workspace.handle}`,
      }),
    );
    return { agent, key: accessToken };
  }
  return { error: t("Braino didn't understand that.") };
}

export function meta({
  params,
  matches,
}: {
  params: { workspaceHandle: string };
  matches: Parameters<typeof metaTranslator>[0];
}) {
  const t = metaTranslator(matches);
  return [
    {
      title: t("Connect your agents · {workspace} · Braino", { workspace: params.workspaceHandle }),
    },
  ];
}

export { setupHeaders as headers } from "~/lib/setup-navigation";

export default function ConnectAgents() {
  useRefreshOnRestore();
  const { handle, runs, run, view, settingUp, team, summary, connection } =
    useLoaderData<typeof loader>();
  const t = useT();
  const hrefFor = useRunHref();
  const title: Record<Run, string> = {
    local: t("Connect your local agents"),
    cloud: t("Connect your cloud agents"),
    personal: t("Connect your personal assistant"),
  };
  const label: Record<Run, string> = {
    local: t("Local"),
    cloud: t("Cloud"),
    personal: t("Personal assistant"),
  };
  const setUp: Record<Run, string> = {
    local: t("Set up local agents"),
    cloud: t("Set up cloud agents"),
    personal: t("Set up a personal assistant"),
  };
  const breadcrumb = (
    <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
      <Link to="/" className="hover:underline">
        {"Braino"}
      </Link>
      <span aria-hidden>›</span>
      <span>{handle}</span>
      <span aria-hidden>›</span>
      {run ? (
        <>
          <Link to={hrefFor(null)} className="hover:underline">
            {t("Connect your agents")}
          </Link>
          <span aria-hidden>›</span>
          <span>{label[run]}</span>
        </>
      ) : (
        <span>{t("Connect your agents")}</span>
      )}
    </nav>
  );
  return (
    <PageMain className="space-y-4 py-6">
      {settingUp && run ? (
        <header className="space-y-4">
          {breadcrumb}
          <ConnectionHeading step={1} />
        </header>
      ) : (
        <PageHeader breadcrumb={breadcrumb} title={run ? title[run] : t("Connect your agents")}>
          <p className="text-xs text-muted-foreground">
            {t(
              "Braino briefs your agents before they act and keeps what they decide in {workspace}.",
              { workspace: handle },
            )}
          </p>
        </PageHeader>
      )}
      {view ? <WaitForAgent view={view} /> : null}
      {run ? (
        <>
          <Card>
            <CardContent className="pt-5">
              {run === "local" ? <Local /> : run === "cloud" ? <CloudSetup /> : <Personal />}
            </CardContent>
          </Card>
          {summary && run !== "personal" ? (
            <Card>
              <CardContent className="space-y-3 pt-5">
                <h2 className="text-base font-semibold">{t("Ask your agent for a summary")}</h2>
                <SummaryNotice />
                <Code text={summary} prose />
              </CardContent>
            </Card>
          ) : null}
          {settingUp && <ToolListPrompt workspace={handle} run={run} personal={!team} />}
          <AgentStatus />
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <Link to="/mcp-tokens" className="text-primary">
              {t("Agent access")}
            </Link>
            {t("Use more agents?")}
            {runs
              .filter((r) => r !== run)
              .map((r) => (
                <Link key={r} to={hrefFor(r)} className="text-primary">
                  {setUp[r]}
                </Link>
              ))}
          </p>
        </>
      ) : (
        <WhereTheyRun runs={runs} hrefFor={hrefFor} />
      )}
      {settingUp && (
        <Form method="post" action="/onboarding" className="sticky bottom-0 z-10">
          <SetupActions
            step="connect"
            disabled={connection !== "ready"}
            status={
              connection === "ready"
                ? t("Your agent saved the list in Agents chats.")
                : connection === "connected"
                  ? t("Agent connected. Approve the list in your agent’s chat to continue.")
                  : connection === "computer"
                    ? t("Signed in from your terminal. Waiting for your agent to connect…")
                    : t("Waiting for your agent to connect…")
            }
          />
        </Form>
      )}
    </PageMain>
  );
}

/** The same page with another answer, keeping the draft's other switches. */
function useRunHref() {
  const { handle } = useLoaderData<typeof loader>();
  const { search } = useLocation();
  return (run: Run | null) => {
    const params = new URLSearchParams(search);
    if (run) params.set("run", run);
    else params.delete("run");
    const query = params.toString();
    return `/workspaces/${handle}/agent${query ? `?${query}` : ""}`;
  };
}

function SummaryNotice() {
  const t = useT();
  return (
    <p className="text-sm">
      {t("Ask your agent for a private summary of how you use your tools. Keep it in your chat.")}
    </p>
  );
}

/** Wrap long commands without changing what gets copied. */
function Code({ text, prose = false }: { text: string; prose?: boolean }) {
  return (
    <div className="neu-well flex items-center gap-2 rounded-md bg-input px-3 py-2">
      {/* What to paste reads left to right in every language. */}
      <code
        dir="ltr"
        className={cn(
          "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-start font-mono text-xs",
          prose && "max-h-40 overflow-y-auto",
        )}
      >
        {text}
      </code>
      <CopyButton text={text} />
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  const { settingUp } = useLoaderData<typeof loader>();
  return (
    <li className="flex gap-3">
      {!settingUp && (
        <span className="neu-surface flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold">
          {n}
        </span>
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {children}
      </div>
    </li>
  );
}

/** Local: one command for every agent on this computer, or Braino added in one agent's own settings. */
function Local() {
  const t = useT();
  return (
    <div className="space-y-6">
      <div className="grid items-stretch gap-4 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <Command />
        <div className="flex items-center justify-center gap-3 lg:flex-col">
          <span className="h-px flex-1 bg-border lg:h-auto lg:w-px" />
          <span className="neu-surface flex size-8 items-center justify-center rounded-full text-xs font-semibold text-muted-foreground">
            {t("or")}
          </span>
          <span className="h-px flex-1 bg-border lg:h-auto lg:w-px" />
        </div>
        <InYourAgent />
      </div>
      <SetupMessage title={t("Then send your agent this message")} />
    </div>
  );
}

/**
 * What a local or cloud agent is sent once Braino is added to it: the message
 * a personal assistant gets (Okiemute, 2026-12-25). Its test Log shows the
 * agent reaches the workspace, and its standing rules hold where no hook runs.
 */
function SetupMessage({ title }: { title?: string }) {
  const { agentSetup } = useLoaderData<typeof loader>();
  const t = useT();
  if (!agentSetup) return null;
  return (
    <div className="space-y-2">
      {title ? <h3 className="text-sm font-semibold">{title}</h3> : null}
      <Code text={agentSetup} prose />
      <p className="text-[11px] text-muted-foreground">
        {t(
          "It writes a test Log now, checks Braino before replying about your work, and records each chat's outcome and decisions, in its own words.",
        )}
      </p>
    </div>
  );
}

/**
 * One command adds Braino, with its hooks, to every agent on this computer:
 * for every project in a personal workspace; in a team's, for the project
 * it runs in, which it links to the workspace, in files the team commits.
 */
function Command() {
  const { host, handle, team } = useLoaderData<typeof loader>();
  const t = useT();
  const command = `npx braino connect ${handle} --host ${host}`;
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">
          {team ? t("Run this in your project's folder") : t("Run one command in your terminal")}
        </h3>
        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
          {t("Recommended")}
        </span>
      </div>
      <Code text={command} />
      {team ? (
        <>
          <p className="text-xs text-foreground/80">
            {t(
              "It sets Braino up in this project for every agent you use, with the hooks that brief them before every prompt and edit, and links the project to {workspace}. Your other projects don't change.",
              { workspace: handle },
            )}
          </p>
          <p className="text-xs text-foreground/80">
            {t(
              "Commit the files it adds. Teammates who pull them only sign in to Braino when their agent asks.",
            )}
          </p>
        </>
      ) : (
        <p className="text-xs text-foreground/80">
          {t(
            "It adds Braino to every agent on this computer, for every project, with the hooks that brief them before every prompt and edit, and opens your browser once to sign in.",
          )}
        </p>
      )}
    </div>
  );
}

/** Or Braino added in one agent's own settings: the editors' links, the CLIs' own commands. */
function InYourAgent() {
  const { mcp, team } = useLoaderData<typeof loader>();
  const t = useT();
  const agents: {
    id: string;
    logo: LogoId;
    name: string;
    code?: string;
    link?: string;
    how: string;
  }[] = [
    {
      id: "claude-code",
      logo: "claude",
      name: "Claude Code",
      code: "claude plugin install braino --marketplace BrainoInc/agents",
      how: t("Adds Braino and its hooks. Then run /mcp and sign in."),
    },
    {
      id: "codex",
      logo: "openai",
      name: "Codex",
      code: "codex plugin marketplace add BrainoInc/agents",
      how: t("Adds Braino and its hooks. Codex asks you to trust the hooks once."),
    },
    {
      id: "cursor",
      logo: "cursor",
      name: "Cursor",
      link: `cursor://anysphere.cursor-deeplink/mcp/install?name=braino&config=${encodeURIComponent(btoa(JSON.stringify({ url: mcp })))}`,
      how: t("Opens Cursor with Braino filled in. Click Install, then sign in."),
    },
    {
      id: "vscode",
      logo: "copilot",
      name: "VS Code",
      link: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: "braino", type: "http", url: mcp }))}`,
      how: t("Opens VS Code with Braino filled in. Click Install, then sign in."),
    },
    {
      id: "antigravity",
      logo: "gemini",
      name: "Antigravity",
      code: "agy plugins install BrainoInc/agents",
      how: t("Adds Braino and its hooks. Then sign in when it asks."),
    },
    {
      id: "other",
      logo: "agent",
      name: t("Another agent"),
      code: mcp,
      how: t("Add Braino by this address in its settings, then sign in when it asks."),
    },
  ];
  // In a team's workspace each agent is set up in the project, in a file the team commits.
  const inProject: Record<string, { code: string; how: string }> = {
    "claude-code": {
      code: `claude mcp add --scope project --transport http braino ${mcp}`,
      how: t("Run this in the project's folder. It saves Braino in .mcp.json: commit it."),
    },
    codex: {
      code: `[mcp_servers.braino]\nurl = "${mcp}"`,
      how: t("Add this to .codex/config.toml in the project, and commit it."),
    },
    cursor: {
      code: JSON.stringify({ mcpServers: { braino: { url: mcp } } }),
      how: t("Save this as .cursor/mcp.json in the project, and commit it."),
    },
    vscode: {
      code: JSON.stringify({ servers: { braino: { type: "http", url: mcp } } }),
      how: t("Save this as .vscode/mcp.json in the project, and commit it."),
    },
  };
  const [picked, setPicked] = useState<string | null>(null);
  const found = agents.find((a) => a.id === picked);
  const agent =
    found && team && inProject[found.id]
      ? { ...found, ...inProject[found.id], link: undefined }
      : found;
  return (
    <div className="min-w-0 space-y-3">
      <h3 className="text-sm font-semibold">{t("Add Braino in your agent")}</h3>
      <ul className="flex flex-wrap gap-1.5">
        {agents.map(({ id, logo, name }) => (
          <li key={id}>
            <button
              type="button"
              aria-pressed={picked === id}
              onClick={() => setPicked(picked === id ? null : id)}
              className={cn(
                "neu-button inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold",
                picked === id && "neu-pressed",
              )}
            >
              <span className="[&>span]:size-4 [&>span]:rounded [&_svg]:size-2.5">
                <PluginLogo brand={logo} />
              </span>
              {name}
            </button>
          </li>
        ))}
      </ul>
      {agent ? (
        <div className="space-y-2">
          {agent.code ? (
            <Code text={agent.code} />
          ) : agent.link ? (
            <a
              href={agent.link}
              target="_blank"
              rel="noreferrer"
              className="neu-button inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-primary no-underline hover:no-underline"
            >
              {t("Add to {agent}", { agent: agent.name })}
              <ExternalLink className="size-3 text-primary" aria-hidden="true" />
            </a>
          ) : null}
          <p className="text-[11px] text-muted-foreground">{agent.how}</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("Pick the agent you use.")}</p>
      )}
    </div>
  );
}

/**
 * A personal assistant: Braino is added in the app's own settings (Muse builds
 * its connector from a chat), its instructions are kept where it keeps the
 * person's, and one message has it write a test Log now and keep standing
 * rules to brief first and record each chat. The message is the same for every assistant.
 */
function Personal() {
  const { mcp, instructions, setup, summary, reader } = useLoaderData<typeof loader>();
  const t = useT();
  const assistants: {
    id: string;
    logo: LogoId;
    name: string;
    link?: string;
    /** What to send it, for an assistant that adds Braino from a chat. */
    message?: string;
    how: string;
    /** It runs no hook, so it keeps Braino's instructions where it keeps the person's. */
    keep?: string;
  }[] = [
    {
      id: "chatgpt",
      logo: "openai",
      name: "ChatGPT",
      link: "https://chatgpt.com/plugins",
      how: t("Add Braino as a custom plugin by its address, then sign in. Your dot uses it too."),
      keep: t(
        "Then go to Settings, then Personalization, turn on Enable customization, and paste this in Custom instructions:",
      ),
    },
    {
      id: "claude",
      logo: "claude",
      name: "Claude",
      link: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Braino&connectorUrl=${encodeURIComponent(mcp)}`,
      how: t("Opens Claude with Braino filled in: click Add, then Connect. Duet uses it too."),
      keep: t(
        "Then click your initials in the lower left, then Settings, and paste this under Instructions for Claude:",
      ),
    },
    {
      id: "gemini",
      logo: "gemini",
      name: "Gemini",
      link: "https://gemini.google.com/customize/connectors",
      how: t("Add a connector by Braino's address, then sign in."),
      keep: t(
        "Then open Menu, then Settings & help, then Personal Intelligence, then Instructions for Gemini. Tap Add +, paste this and tap Submit:",
      ),
    },
    {
      id: "grok",
      logo: "agent",
      name: "Grok",
      link: "https://grok.com/connectors",
      how: t("Click New Connector, then Custom, and add Braino by its address."),
      keep: t("Then open Grok's settings, then Customize, and paste this in Custom Instructions:"),
    },
    {
      id: "muse",
      logo: "agent",
      name: "Muse",
      message: `Build a custom connector to Braino, the MCP server at ${mcp}. Have the user sign in with OAuth, then save it as a skill.`,
      how: t("Send Muse this in a chat: it builds Braino's connector and asks you to sign in."),
    },
  ];
  const [picked, setPicked] = useState<string | null>(null);
  const assistant = assistants.find((a) => a.id === picked);
  return (
    <ol className="space-y-6">
      <Step n={1} title={t("Add Braino to your assistant")}>
        <ul className="flex flex-wrap gap-1.5">
          {assistants.map(({ id, logo, name }) => (
            <li key={id}>
              <button
                type="button"
                aria-pressed={picked === id}
                onClick={() => setPicked(picked === id ? null : id)}
                className={cn(
                  "neu-button inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold",
                  picked === id && "neu-pressed",
                )}
              >
                <span className="[&>span]:size-4 [&>span]:rounded [&_svg]:size-2.5">
                  <PluginLogo brand={logo} />
                </span>
                {name}
              </button>
            </li>
          ))}
        </ul>
        {assistant ? (
          <div className="space-y-2">
            {assistant.message ? (
              <Code text={assistant.message} prose />
            ) : (
              <>
                <a
                  href={assistant.link}
                  target="_blank"
                  rel="noreferrer"
                  className="neu-button inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-primary no-underline hover:no-underline"
                >
                  {t("Add to {agent}", { agent: assistant.name })}
                  <ExternalLink className="size-3 text-primary" aria-hidden="true" />
                </a>
                <Code text={mcp} />
              </>
            )}
            <p className="text-[11px] text-muted-foreground">{assistant.how}</p>
            {assistant.keep && !reader ? (
              <>
                <p className="text-[11px] text-muted-foreground">{assistant.keep}</p>
                <Code text={instructions} prose />
              </>
            ) : null}
            {!reader ? (
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "Let Braino's tools run without asking, in {agent}'s settings for Braino, or it stops to ask each time it writes.",
                  { agent: assistant.name },
                )}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("Pick the assistant you use.")}</p>
        )}
      </Step>
      {setup ? (
        <Step n={2} title={t("Send it this message")}>
          {summary ? <SummaryNotice /> : null}
          <Code text={setup} prose />
          {!reader ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                "It writes a test Log now, checks Braino before replying about your work, and records each chat's outcome and decisions, in its own words. Your conversations stay with your assistant.",
              )}
            </p>
          ) : null}
        </Step>
      ) : null}
    </ol>
  );
}

/** The repository is set up by the same command, run in it and committed, or by Braino's pull request. */
function RepositorySetup() {
  const { handle, host } = useLoaderData<typeof loader>();
  const t = useT();
  return (
    <div className="space-y-2">
      <Code text={`npx braino connect ${handle} --host ${host}`} />
      <p className="text-[11px] text-muted-foreground">
        {t("Run this in the repository's folder, then commit and push the files it adds.")}
      </p>
      <p className="text-[11px] text-muted-foreground">
        {t(
          "Or have an owner connect the repository to Braino on GitHub: Braino opens a pull request with the same files.",
        )}{" "}
        <Link to="/integrations/github-app" className="text-primary">
          {t("Connect Braino to GitHub")}
        </Link>
      </p>
    </div>
  );
}

type CloudAgent = "Copilot" | "Codex" | "Cursor";

/**
 * Cloud: the repository is set up by a pull request, then each agent that
 * can't sign in in a browser gets a key, which acts as the person who made it.
 */
function CloudSetup() {
  const { handle, agentSetup } = useLoaderData<typeof loader>();
  const t = useT();
  const agents: { logo: LogoId; name: string; how: string; key?: CloudAgent }[] = [
    {
      logo: "claude",
      name: "Claude Code",
      how: t(
        "No key: it signs in with your Claude account once Braino is added to Claude. If its environment limits the network, allow Braino's domain.",
      ),
    },
    {
      logo: "copilot",
      name: "Copilot",
      how: t("Paste the key and Braino's settings in the repository's Copilot settings."),
      key: "Copilot",
    },
    {
      logo: "openai",
      name: "Codex",
      how: t("Paste the key in its environment's secrets, then publish the environment."),
      key: "Codex",
    },
    {
      logo: "cursor",
      name: "Cursor",
      how: t("Paste the key in Cursor's cloud agent settings."),
      key: "Cursor",
    },
  ];
  return (
    <ol className="space-y-6">
      <Step n={1} title={t("Set up the repository")}>
        <p className="text-xs text-foreground/80">
          {t(
            "A cloud agent works in a copy of your repository, so Braino and its hooks go in the repository.",
          )}
        </p>
        <RepositorySetup />
      </Step>
      <Step n={2} title={t("Give each agent a key")}>
        <p className="text-xs text-foreground/80">
          {t(
            "A cloud task has no one to sign in, so it uses a key. A key acts as you in {workspace} for a year, or until you revoke it on Agent access.",
            { workspace: handle },
          )}
        </p>
        <ul className="divide-y divide-border">
          {agents.map(({ logo, name, how, key }) => (
            <li key={name} className="space-y-2 py-2.5">
              <div className="flex items-center gap-3">
                <PluginLogo brand={logo} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{name}</span>
                  <span className="block text-[11px] text-muted-foreground">{how}</span>
                </span>
                {key ? null : (
                  <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
                )}
              </div>
              {key ? <KeyMaker agent={key} /> : null}
            </li>
          ))}
        </ul>
      </Step>
      {agentSetup ? (
        <Step n={3} title={t("Send each agent this message")}>
          <SetupMessage />
        </Step>
      ) : null}
    </ol>
  );
}

/** Makes a cloud agent's key, shows it once, and says where it goes. */
function KeyMaker({ agent }: { agent: CloudAgent }) {
  const { host, mcp, handle } = useLoaderData<typeof loader>();
  const t = useT();
  const fetcher = useFetcher<ActionResult>();
  const made = fetcher.data;
  const domain = new URL(host).host;
  if (made && "key" in made && made.agent === agent) {
    return (
      <div className="space-y-2 ps-11">
        <p className="text-[11px] text-foreground/80">
          {t("Copy it now: Braino shows it only once.")}
        </p>
        <Code text={made.key} />
        {agent === "Copilot" ? (
          <>
            <p className="text-[11px] text-foreground/80">
              {t(
                "In the repository on GitHub, open Settings, then Secrets and variables, then Agents, and add it twice: as BRAINO_TOKEN, for the hook, and as COPILOT_MCP_BRAINO_TOKEN, for Braino's tools. Then open Settings, Copilot, Cloud agent, and paste this under MCP configuration:",
              )}
            </p>
            <Code
              text={JSON.stringify(
                {
                  mcpServers: {
                    braino: {
                      type: "http",
                      url: mcp,
                      headers: { Authorization: "Bearer $COPILOT_MCP_BRAINO_TOKEN" },
                      tools: ["*"],
                    },
                  },
                },
                null,
                2,
              )}
            />
            <p className="text-[11px] text-foreground/80">
              {t("If its firewall is on, add {domain} to its allowlist.", { domain })}
            </p>
          </>
        ) : agent === "Codex" ? (
          // A Codex cloud task runs no hook and reads no MCP settings: the
          // install script's line leaves Braino's section where a task that
          // starts above the repositories reads it, and stops a commit no
          // brief shows once (braino-hook.mjs install-commit-gate).
          <>
            <p className="text-[11px] text-foreground/80">
              {t(
                "In Codex, open Settings, Codex Cloud, Environments, and edit the repository's environment. Under Network secrets, add it as BRAINO_TOKEN with {domain} as its allowed domain, and add this line to its Install script:",
                { domain },
              )}
            </p>
            <Code text={commitGateCommand(host, handle)} />
            <p className="text-[11px] text-foreground/80">
              {t(
                "Make sure Allow Codex to access internet is on, then choose Save and publish: new tasks start from the published environment.",
              )}
            </p>
          </>
        ) : (
          <p className="text-[11px] text-foreground/80">
            {t("In Cursor Settings, open Cloud Agents, then Secrets, and add it as BRAINO_TOKEN.")}
          </p>
        )}
      </div>
    );
  }
  return (
    <fetcher.Form method="post" className="ps-11">
      <input type="hidden" name="intent" value="cloud-key" />
      <input type="hidden" name="agent" value={agent} />
      <button
        type="submit"
        disabled={fetcher.state !== "idle"}
        className="neu-button inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold"
      >
        <KeyRound className="size-3.5" aria-hidden="true" />
        {fetcher.state === "idle" ? t("Make a key") : t("Making…")}
      </button>
      {made && "error" in made ? (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {made.error}
        </p>
      ) : null}
    </fetcher.Form>
  );
}

/** The person's agents signed in to Braino for this workspace, and the computers their hooks run on. */
function AgentStatus() {
  const { agents, hooks, computers, settingUp, connection } = useLoaderData<typeof loader>();
  const t = useT();
  // It updates by itself: the person runs the command or signs an agent in elsewhere.
  const { revalidate, state } = useRevalidator();
  useEffect(() => {
    if (connection === "ready") return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && state === "idle") revalidate();
    }, 5000);
    return () => clearInterval(timer);
  }, [revalidate, state, connection]);
  if (settingUp) {
    const names = [...new Set([...agents.map((a) => a.name), ...hooks.map((h) => h.agent)])];
    if (!names.length || (connection !== "connected" && connection !== "ready")) return null;
    return (
      <ul className="divide-y divide-border">
        {names.map((name) => (
          <li key={name} className="flex items-center gap-3 py-2 text-sm">
            <PluginLogo brand={agentLogo(name)} />
            <span className="min-w-0 flex-1 break-words font-semibold">{name}</span>
            <span className="inline-flex items-center gap-1 text-xs text-primary">
              <CheckCircle2 className="size-4" aria-hidden="true" />
              {t("Connected")}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  const when = (at: string) =>
    new Date(at).toLocaleString(t.locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">{t("Connected so far")}</h2>
          <span className="ms-auto text-[11px] text-muted-foreground">
            {t("Updates by itself")}
          </span>
        </div>
        {agents.length === 0 && hooks.length === 0 && computers.length === 0 ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {t("Waiting for your first agent. It shows here as soon as it reaches Braino.")}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {agents.map((agent) => (
              <li key={agent.name} className="flex items-center gap-3 py-2.5">
                <PluginLogo brand={agentLogo(agent.name)} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{agent.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    {agent.wroteAt
                      ? t("Last wrote {when}", { when: when(agent.wroteAt) })
                      : t("Signed in {when}. Nothing written yet.", {
                          when: when(agent.connectedAt),
                        })}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-primary">
                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  {t("Signed in")}
                </span>
              </li>
            ))}
            {computers.map((computer) => (
              <li key={computer.id} className="flex items-center gap-3 py-2.5">
                <PluginLogo brand="braino" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">
                    {t("Hooks on {computer}", { computer: computer.name })}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {computer.lastUsedAt
                      ? t("Last briefed an agent {when}", { when: when(computer.lastUsedAt) })
                      : t("Not run yet: start an agent in a project")}
                  </span>
                </span>
                {computer.lastUsedAt ? (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-primary">
                    <CheckCircle2 className="size-3.5" aria-hidden="true" />
                    {t("Hooks running")}
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                    <TriangleAlert className="size-3.5" aria-hidden="true" />
                    {t("Waiting")}
                  </span>
                )}
              </li>
            ))}
            {hooks.map((hook) => (
              <li key={hook.agent} className="flex items-center gap-3 py-2.5">
                <PluginLogo brand="braino" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">
                    {t("Braino hook in {agent}", { agent: hook.agent })}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {t("Last briefed an agent {when}", { when: when(hook.briefedAt) })}
                  </span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-primary">
                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  {t("Hooks running")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** The logo for an agent's name, as Braino names the agents that sign in. */
function agentLogo(name: string): LogoId {
  const n = name.toLowerCase();
  if (n.includes("claude")) return "claude";
  if (n.includes("codex") || n.includes("chatgpt") || n.includes("openai")) return "openai";
  if (n.includes("cursor")) return "cursor";
  if (n.includes("copilot") || n.includes("vs code") || n.includes("visual studio"))
    return "copilot";
  if (n.includes("gemini") || n.includes("antigravity")) return "gemini";
  return "agent";
}
