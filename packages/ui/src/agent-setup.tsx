import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card.js";
import { classes as cn } from "./classes.js";
const PRIMARY =
  "neu-button inline-flex items-center justify-center gap-1.5 text-center rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90";

export const AGENT_STEPS = ["mcp", "agent"] as const;
export type AgentStep = (typeof AGENT_STEPS)[number];
export const AGENT_TITLES = {
  mcp: msg("Connect Braino to your agent"),
  agent: msg("Ask your agent to start using Braino"),
};
export interface AgentSetupView {
  workspaceHandle: string;
  joinedAs: "creator" | "invitee";
  personal: boolean;
  pending: AgentStep;
  agentsChatsHandle: string | null;
}

export function AgentSteps({
  view,
  wait,
  refusal,
}: { view: AgentSetupView; wait: ReactNode; refusal?: string }) {
  const t = useT();
  const creator = view.joinedAs === "creator";
  const handle = view.workspaceHandle;

  return (
    <Card aria-label={t("Set up {handle}", { handle })}>
      <CardHeader>
        <CardTitle>
          {creator ? t("Set up {handle}", { handle }) : t("Get started in {handle}", { handle })}
        </CardTitle>
        <CardDescription>
          {creator
            ? view.personal
              ? t(
                  "One last thing: your agents. Two steps to shared knowledge and context for you and your agents.",
                )
              : t(
                  "One last thing: your agents. Two steps to shared knowledge and context for your team and its agents; each colleague connects their own.",
                )
            : t(
                "You joined {handle}. Two steps left: connect Braino to your agent, then ask it to start using Braino here.",
                { handle },
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-0">
        {refusal ? (
          <p className="mx-5 neu-surface rounded-md bg-destructive/5 p-3 text-sm text-destructive">
            {t(refusal)}
          </p>
        ) : null}
        <ol className="divide-y divide-border border-t border-border">
          {AGENT_STEPS.map((step, index) => (
            <StepRow
              key={step}
              number={index + 1}
              step={step}
              done={index < AGENT_STEPS.indexOf(view.pending)}
              current={step === view.pending}
            >
              {step === view.pending ? <StepBody view={view} wait={wait} /> : null}
            </StepRow>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

function StepRow({
  number,
  step,
  done,
  current,
  children,
}: {
  number: number;
  step: AgentStep;
  done: boolean;
  current: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  return (
    <li
      aria-current={current ? "step" : undefined}
      className={cn("flex items-start gap-3 px-5 py-4", !done && !current && "opacity-60")}
    >
      <span
        className={cn(
          "neu-surface flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
          current ? "bg-primary text-primary-foreground" : "text-primary",
        )}
      >
        {done ? <span aria-label={t("Done")}>{"✓"}</span> : number}
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className={cn("text-sm font-semibold", current && "text-base")}>
            {t(AGENT_TITLES[step])}
          </h3>
          {done ? (
            <span className="shrink-0 text-xs font-semibold text-muted-foreground">
              {t("Done")}
            </span>
          ) : null}
        </div>
        {children}
      </div>
    </li>
  );
}

export function AgentWaitLabel({ view }: { view: AgentSetupView }) {
  const t = useT();
  return (
    <output className="flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-e-transparent motion-reduce:animate-none"
      />
      {view.pending === "mcp" ? (
        <span>
          {t(
            "Waiting for you to sign in to Braino from your agent. This page moves on by itself once you do.",
          )}
        </span>
      ) : (
        <span>
          {t.rich(
            "Waiting for your agent's note in <chats></chats>. This page moves on by itself once it arrives.",
            { chats: () => <AgentsChats view={view} /> },
          )}
        </span>
      )}
    </output>
  );
}

function AgentsChats({ view }: { view: AgentSetupView }) {
  const t = useT();
  return (
    <span className="font-mono">
      {view.agentsChatsHandle ??
        t("{handle}'s Agents chats collection", { handle: view.workspaceHandle })}
    </span>
  );
}

function StepBody({ view, wait }: { view: AgentSetupView; wait: ReactNode }) {
  const t = useT();
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        {view.pending === "mcp"
          ? t(
              "Add Braino to the agents you use so they can read and write in {handle}. When Braino asks what an agent may reach, include {handle}.",
              { handle: view.workspaceHandle },
            )
          : t.rich(
              "Send your agent its message, the last of the steps for your agents. It starts using Braino in {handle} and notes in <chats></chats> that it received the message.",
              { handle: view.workspaceHandle, chats: () => <AgentsChats view={view} /> },
            )}
      </p>
      <a href={`/workspaces/${view.workspaceHandle}/agent`} className={PRIMARY}>
        {t("Open the steps for your agents")}
      </a>
      {wait}
    </div>
  );
}
