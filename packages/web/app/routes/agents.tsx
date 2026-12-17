import { useT } from "@braino/shared/i18n/react";
import { PageMain } from "@braino/ui";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { AgentInstructionsBlock, CopyButton } from "~/components/agent-instructions-block";
import { CONNECT_AGENT_PATH, agentInstructions } from "~/lib/agent-instructions";
import { commitGateCommand, hookInstallSnippets } from "~/lib/braino-hook-install";
import { publicOrigin } from "~/lib/public-origin.server";
import { metaTranslator } from "~/locales/catalog";

/**
 * /agents: the instructions to give an agent, with a Copy button, and how to
 * install the Braino hook, which loads them at the start of every session, and
 * the commit gate for an agent that runs no hook. Ported from hosted Braino;
 * the discovery probes (routes/agent-probes[.]ts) lead here. Hosted's lines on
 * its public MCP server and agent-started workspaces stay there: this instance
 * serves one workspace, to its members.
 */
export function loader({ request }: { request: Request }) {
  const baseUrl = publicOrigin(request);
  return {
    instructions: agentInstructions(baseUrl),
    hook: hookInstallSnippets(baseUrl),
    commitGate: commitGateCommand(baseUrl),
  };
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [
    { title: t("Instructions for agents · Braino") },
    { name: "description", content: t("The instructions to give an agent so it uses Braino.") },
  ];
}

/** Code inside a sentence: a command, a path, a line the agent writes. */
const code = (children: ReactNode) => <code>{children}</code>;

export default function AgentsPage({ loaderData }: { loaderData: ReturnType<typeof loader> }) {
  const t = useT();
  return (
    <PageMain className="space-y-12 py-12 md:py-16">
      <h1 className="sr-only">{t("Instructions for agents")}</h1>
      <div className="space-y-6">
        <p className="text-sm text-muted-foreground">
          {t.rich(
            "First connect your agents to your workspace, on <link>Connect your agents</link>. These are the instructions Braino gives it: Claude Code, Codex, Gemini CLI, GitHub Copilot and Cursor load them at every session with the Braino hook below, and other agents keep a short version in their custom instructions.",
            { link: (children) => <Link to={CONNECT_AGENT_PATH}>{children}</Link> },
          )}
        </p>
        <AgentInstructionsBlock
          title={t("To use Braino with your agent(s), give them these instructions:")}
          instructions={loaderData.instructions}
        />
      </div>
      <section id="hook" className="flex min-w-0 flex-col gap-4">
        <h2 className="text-sm font-semibold">{t("Then install the Braino hook:")}</h2>
        <p className="text-sm text-muted-foreground">
          {t.rich(
            "One script loads these instructions and the workspace's standing orders at session start (its charter, rules, collections and what changed since the last session), then briefs the agent before each prompt and each file edit, with the reminder line first. What leaves the machine is what the brief needs: the workspace, when the last session started and which copy of the script this is, at session start; the first {chars} characters of a prompt, before it; the path of a file, before it changes; each with the token, and nothing else. At session start it also installs a git hook in the checkout, unless one is there already, that ends each commit made within two hours of a brief with the brief's <code>{briefLine}</code> line, so its pull request shows the work went through Braino; that line leaves with your commits when you push them, not through the hook. So the project keeps no copy of the instructions, only its workspace's URL in <code>{workspaceFile}</code>. It reads the token from <code>{tokensFile}</code>, which the command on Connect your agents saves for the computer, out of git, chat, and model context: the token reads what you can read in the workspace, as you. Without a token, the hook sends you to that page; when it cannot reach Braino, the agent gets the reminder alone.",
            {
              chars: 2000,
              briefLine: "Braino-Brief:",
              workspaceFile: ".braino/workspace",
              tokensFile: "~/.braino/hook-tokens.json",
              code,
            },
          )}
        </p>
        {loaderData.hook.map((snippet) => (
          <div key={snippet.title} className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <h3 className="text-xs font-semibold text-muted-foreground">{t(snippet.title)}</h3>
              <CopyButton text={snippet.text} />
            </div>
            <pre className="neu-well min-w-0 whitespace-pre-wrap rounded-lg [overflow-wrap:anywhere] bg-input p-4 text-start font-mono text-xs leading-relaxed">
              {snippet.text}
            </pre>
          </div>
        ))}
      </section>
      <section id="commit-gate" className="flex min-w-0 flex-col gap-4">
        <h2 className="text-sm font-semibold">
          {t("For an agent that runs no hook, the commit gate:")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t.rich(
            "This saves the hook in <code>{hookFolder}</code> and installs a git hook in the checkout that stops a commit whose message has no <code>{briefLine}</code> line, once, and prints a brief on what it changes, so the agent reads it and commits again with its line. Run it in a cloud environment's setup script, with the token in <code>{tokenVariable}</code>. Run in the folder above an environment's repositories, it installs the git hook in each, and leaves a Braino section in that folder's <code>{agentsFile}</code>, which a task that starts there reads. When it cannot reach Braino, the commit goes through.",
            {
              hookFolder: "~/.braino",
              briefLine: "Braino-Brief:",
              tokenVariable: "BRAINO_TOKEN",
              agentsFile: "AGENTS.md",
              code,
            },
          )}
        </p>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center justify-end gap-4">
            <CopyButton text={loaderData.commitGate} />
          </div>
          <pre className="neu-well min-w-0 whitespace-pre-wrap rounded-lg [overflow-wrap:anywhere] bg-input p-4 text-start font-mono text-xs leading-relaxed">
            {loaderData.commitGate}
          </pre>
        </div>
      </section>
    </PageMain>
  );
}
