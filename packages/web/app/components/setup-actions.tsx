import { useT } from "@braino/shared/i18n/react";
import { ArrowRight } from "lucide-react";
import { useNavigation } from "react-router";
import { SETUP_PROMPT_PREVIEW, ownerSetupMessage } from "~/lib/agent-instructions";
import type { Run } from "~/lib/agent-runs";
import { CopyButton } from "./agent-instructions-block";

// Material 3 title medium, in Braino's text face.
export function ConnectionHeading({ step }: { step: 1 | 2 }) {
  const t = useT();
  const Heading = step === 1 ? "h1" : "h2";
  return (
    <Heading className="text-base font-medium leading-6 tracking-[0.15px]">
      <span className="text-primary">
        {step.toLocaleString(t.locale)}
        {"."}
      </span>{" "}
      {step === 1 ? t("Connect agent") : t("Test connection")}
    </Heading>
  );
}

export function ToolListPrompt({
  workspace,
  run,
  personal,
}: {
  workspace: string;
  run: Run;
  personal: boolean;
}) {
  const t = useT();
  const message = ownerSetupMessage(workspace, run === "personal" ? "connector" : "tools");
  return (
    <section className="space-y-3 pt-2">
      <ConnectionHeading step={2} />
      <p className="text-sm text-muted-foreground">
        {run === "local" && !personal
          ? t("Copy the full prompt and send it in a new chat in the same project.")
          : t("Copy the full prompt and send it in a new chat with your agent.")}{" "}
        {t("Choose Allow if prompted.")}
      </p>
      <div className="neu-well flex flex-col items-start gap-3 rounded-md bg-input p-4 sm:flex-row sm:items-center sm:gap-5">
        <p dir="ltr" className="min-w-0 flex-1 text-start text-sm leading-relaxed">
          {SETUP_PROMPT_PREVIEW}
        </p>
        <CopyButton text={message} label={t("Copy full prompt")} />
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          "Once you approve the list in your agent’s chat, anyone with access to Agents chats can read it.",
        )}
      </p>
    </section>
  );
}

export function SetupActions({
  step,
  disabled,
  status,
}: {
  step: "agent" | "audience" | "connect" | "communication";
  disabled?: boolean;
  status?: string;
}) {
  const t = useT();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  return (
    <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-3 border-t border-border bg-background py-4">
      <input type="hidden" name="from" value={step} />
      {status && (
        <span aria-live="polite" className="me-auto text-sm">
          {status}
        </span>
      )}
      {/* Keep Continue as the default when pressing Enter in a custom channel field. */}
      <button
        name="intent"
        type="submit"
        value={step === "connect" ? "continue" : step}
        disabled={disabled || busy}
        className="neu-button order-last inline-flex min-h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {busy && navigation.formData?.get("intent") === "communication"
          ? t("Finding collections…")
          : t("Continue")}
        <ArrowRight className="size-4 rtl:rotate-180" aria-hidden />
      </button>
      <button
        name="intent"
        type="submit"
        value="skip"
        formNoValidate
        disabled={busy}
        className="neu-button min-h-10 rounded-md px-4 text-sm text-primary"
      >
        {t("Skip")}
      </button>
    </div>
  );
}
