import { useT } from "@braino/shared/i18n/react";
import { ArrowRight } from "lucide-react";
import { useNavigation } from "react-router";
import { CopyButton } from "./agent-instructions-block";

// Some clients receive the setup instructions but wait for a user message.
export function ToolListPrompt({
  workspace,
  connection,
  personal,
}: {
  workspace: string;
  connection?: "waiting" | "computer" | "connected";
  personal: boolean;
}) {
  const t = useT();
  const message = t(
    "List the tools I use and how I use them, then ask me before saving the list in Agents chats to recommend collections for {workspace}.",
    { workspace },
  );
  const prompt = (
    <div className="neu-well mt-2 flex items-center gap-3 rounded-md bg-input p-3">
      <p className="min-w-0 flex-1 break-words">{message}</p>
      <CopyButton text={message} />
    </div>
  );
  return (
    <div className="space-y-2 text-sm">
      {connection === "computer" ? (
        <>
          <p className="font-semibold">
            {personal
              ? t("Start a new chat in your agent.")
              : t("Start a new chat in the project where you ran the command.")}
          </p>
          <p>{t("Send this message and choose Allow if prompted.")}</p>
          {prompt}
        </>
      ) : (
        <details open={connection === "connected"}>
          <summary className="cursor-pointer text-primary">
            {t("If your agent hasn’t replied, send this message")}
          </summary>
          {prompt}
        </details>
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          "Once you approve the list in your agent’s chat, anyone with access to Agents chats can read it.",
        )}
      </p>
    </div>
  );
}

export function SetupActions({
  step,
  disabled,
  status,
}: {
  step: "agent" | "audience" | "connect" | "uses";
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
      {/* Keep Continue as the default when pressing Enter in a tool field. */}
      <button
        name="intent"
        type="submit"
        value={step === "connect" ? "continue" : step}
        disabled={disabled || busy}
        className="neu-button order-last inline-flex min-h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {busy && navigation.formData?.get("intent") === "uses"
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
