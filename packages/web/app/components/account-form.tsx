import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import type * as React from "react";
import { useState } from "react";
import { useNavigation, useSubmit } from "react-router";

// The pieces of the small cards a person confirms their sign-in and sets up
// their second factor with (decision_01M64JTHX33N5YJG802NW7Q0YD), ported from
// Hosted Braino: a labeled field, the card's one primary button, the form that
// ends in a passkey ceremony when it needs one, and the error it shows.

export function AccountField({
  label,
  ...input
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <input
        {...input}
        className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}

const PRIMARY =
  "neu-button bg-primary text-primary-foreground hover:opacity-90 flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold disabled:opacity-60";

export function AccountSubmit({ children }: { children: React.ReactNode }) {
  return (
    <button type="submit" className={PRIMARY}>
      {children}
    </button>
  );
}

/** Why a passkey ceremony stopped in the browser, in words. A password
 *  manager such as LastPass can close its prompt with no passkey and no error,
 *  which @simplewebauthn/browser reports as "… was not completed". */
export function passkeyProblem(err: unknown): string {
  const { name, message } = (err ?? {}) as { name?: string; message?: string };
  if (
    name === "NotAllowedError" ||
    name === "AbortError" ||
    message === "Registration was not completed" ||
    message === "Authentication was not completed"
  ) {
    return msg("The passkey prompt closed before it finished. Try again.");
  }
  if ((err as { code?: string } | null)?.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return msg("This device already has a passkey for your account.");
  }
  return msg("Your browser couldn't use a passkey. Try again.");
}

/**
 * A form whose submit button ends in a passkey: it asks /passkey-options for
 * what the browser's passkey provider needs, lets the provider use one of the
 * person's passkeys (`use`) or make a new one (`add`), and posts the form's
 * fields to the page's action with what the provider signed as `response`. It
 * posts them as they are when it asks for no passkey, or when an authenticator
 * or recovery code typed in its `code` field stands in for the passkey to use.
 * `approval` names the phone approval a passkey is used for on
 * /sign-in/approve, where the phone has taken no password.
 */
export function AccountForm({
  passkey,
  approval,
  submitLabel,
  children,
}: {
  passkey: "use" | "add" | null;
  approval?: string | undefined;
  submitLabel: string;
  children: React.ReactNode;
}) {
  const t = useT();
  const submit = useSubmit();
  const busy = useNavigation().state !== "idle";
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function run(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setProblem(null);
    if (!passkey || (passkey === "use" && String(fields.get("code") ?? "").trim())) {
      submit(fields, { method: "post" });
      return;
    }
    setRunning(true);
    try {
      const browser = await import("@simplewebauthn/browser");
      if (!browser.browserSupportsWebAuthn()) {
        setProblem(msg("This browser can't use passkeys. Try Safari, Chrome, Edge or Firefox."));
        return;
      }
      const answer = await fetch("/passkey-options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: passkey, ...(approval ? { approval } : {}) }),
      });
      const body = (await answer.json()) as { options?: unknown; error?: string };
      if (!answer.ok || !body.options) {
        setProblem(body.error ?? msg("Braino couldn't start the passkey. Try again."));
        return;
      }
      const response =
        passkey === "use"
          ? await browser.startAuthentication({ optionsJSON: body.options as never })
          : await browser.startRegistration({ optionsJSON: body.options as never });
      fields.set("response", JSON.stringify(response));
      submit(fields, { method: "post" });
    } catch (err) {
      setProblem(passkeyProblem(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <form method="post" onSubmit={run} className="space-y-3">
      {children}
      <button type="submit" className={PRIMARY} disabled={running || busy}>
        {submitLabel}
      </button>
      <AccountError error={problem && t(problem)} />
    </form>
  );
}

export function AccountError({ error }: { error: string | null | undefined }) {
  return error ? (
    <p className="text-xs text-destructive" role="alert">
      {error}
    </p>
  ) : null;
}
