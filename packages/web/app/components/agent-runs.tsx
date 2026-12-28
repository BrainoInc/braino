import { useT } from "@braino/shared/i18n/react";
import { ArrowRight, Cloud, Laptop, MessageCircle } from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router";
import type { Run } from "~/lib/agent-runs";
/** The one question, on its own: where the person's agents run. */
export function WhereTheyRun({
  runs,
  hrefFor,
}: { runs: readonly Run[]; hrefFor?: (run: Run) => string }) {
  const t = useT();
  const choices: Record<Run, { icon: typeof Cloud; label: string; who: string }> = {
    local: {
      icon: Laptop,
      label: t("Local"),
      who: t("Claude Code, Codex, Cursor, VS Code and Antigravity on your computer"),
    },
    cloud: {
      icon: Cloud,
      label: t("Cloud"),
      who: t("Claude Code, Copilot, Codex and Cursor working on GitHub without you"),
    },
    personal: {
      icon: MessageCircle,
      label: t("Personal assistant"),
      who: t("ChatGPT and its dot, Claude and Duet, Gemini, Grok and Muse"),
    },
  };
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold">{t("Where do your agents run?")}</h2>
      <div className="flex flex-col items-stretch gap-3 lg:flex-row lg:items-center">
        {runs.map((run, i) => {
          const { icon: Icon, label, who } = choices[run];
          const style =
            "neu-button flex flex-1 items-center gap-4 self-stretch rounded-lg p-5 text-start text-primary no-underline hover:no-underline";
          const content = (
            <>
              <Icon className="size-7 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-semibold">{label}</span>
                <span className="block text-xs text-muted-foreground">{who}</span>
              </span>
              {hrefFor && (
                <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden="true" />
              )}
            </>
          );
          return (
            <Fragment key={run}>
              {i > 0 ? (
                <span className="text-center text-xs text-muted-foreground">{t("or")}</span>
              ) : null}
              {hrefFor ? (
                <Link to={hrefFor(run)} className={style}>
                  {content}
                </Link>
              ) : (
                <label
                  className={`${style} cursor-pointer has-checked:ring-2 has-checked:ring-primary`}
                >
                  <input type="radio" name="run" value={run} required className="accent-primary" />
                  {content}
                </label>
              )}
            </Fragment>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t("Use more than one? Set up one, then the next.")}
      </p>
    </section>
  );
}
