import { useT } from "@braino/shared/i18n/react";
import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";

export function PasskeyOffer({ userId, url }: { userId: string; url: string }) {
  const t = useT();
  const key = `braino:passkey-offer:${userId}`;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    try {
      setVisible(!sessionStorage.getItem(key));
    } catch {
      setVisible(true);
    }
  }, [key]);
  function dismiss() {
    setVisible(false);
    try {
      sessionStorage.setItem(key, "dismissed");
    } catch {
      /* Storage may be disabled. */
    }
  }
  if (!visible) return null;
  return (
    <aside className="flex flex-wrap items-center gap-4 rounded-lg border border-border p-4">
      <div className="me-auto space-y-1">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <KeyRound className="size-4 text-primary" aria-hidden />
          {t("Sign in faster next time")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("Use a passkey after your password to skip the email code.")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={dismiss}
          className="neu-button min-h-10 rounded-md px-4 text-sm text-primary"
        >
          {t("Not now")}
        </button>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={dismiss}
          className="neu-button inline-flex min-h-10 items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground"
        >
          {t("Add passkey")}
        </a>
      </div>
    </aside>
  );
}
