import { useT } from "@braino/shared/i18n/react";
import { type AgentSetupView, type AgentStep, AgentWaitLabel } from "@braino/ui";
import { useEffect, useRef } from "react";
import { useFetcher, useNavigate, useRevalidator, useSearchParams } from "react-router";
const AGENT_POLL_MS = 4000;
export function WaitForAgent({ view }: { view: AgentSetupView }) {
  const fetcher = useFetcher<{ pending: AgentStep | null }>();
  const revalidator = useRevalidator();
  const navigate = useNavigate();
  const action = "/onboarding/agent";

  const load = fetcher.load;
  useEffect(() => {
    if (fetcher.state !== "idle") return;
    const timer = setTimeout(() => load(action), AGENT_POLL_MS);
    return () => clearTimeout(timer);
  }, [load, fetcher.state]);

  // One move when the poll first says the person is past this step: the
  // poll's step and the page's change only when the answer or the page does,
  // never on a render, so the effect can't run itself in a loop.
  const polled = fetcher.data?.pending;
  const revalidate = revalidator.revalidate;
  useEffect(() => {
    if (polled === undefined || polled === view.pending) return;
    if (polled === null) navigate("/?onboarding=done", { replace: true });
    else revalidate();
  }, [polled, view.pending, navigate, revalidate]);

  return <AgentWaitLabel view={view} />;
}
export function SetupComplete({ handle }: { handle: string }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const ref = useRef<HTMLDialogElement>(null);
  const t = useT();
  const done = params.get("onboarding") === "done";
  useEffect(() => {
    if (done) ref.current?.showModal();
  }, [done]);
  if (!done) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby="setup-complete"
      className="m-auto w-full max-w-sm space-y-4 rounded-lg bg-card p-6 text-foreground backdrop:bg-black/40"
      onClose={() => navigate("/", { replace: true })}
    >
      <h2 className="text-lg font-semibold" id="setup-complete">
        {t("{handle} is set up", { handle })}
      </h2>
      <p className="text-sm">
        {t(
          "Your agent is working in Braino: it loads the workspace's context before it answers and records what it decides.",
        )}
      </p>
      <form method="dialog">
        <button
          type="submit"
          className="neu-button rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
        >
          {t("Done")}
        </button>
      </form>
    </dialog>
  );
}
