import { useT } from "@braino/shared/i18n/react";
import { ArrowRight } from "lucide-react";
import { useNavigation } from "react-router";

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
