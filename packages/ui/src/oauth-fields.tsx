import { useT } from "@braino/shared/i18n/react";
import { type ReactNode, createContext, useContext, useState } from "react";

export const OAuthProviders = createContext<readonly string[]>([]);

// Only an exact connector/plugin ID can opt into a gateway connection.
// The Slack chat plugin has a separate installation and permission set.
export function oauthProvider(id: string | undefined, modelProvider?: string) {
  switch (id) {
    case "slack":
      return "slack";
    case "google_drive":
      return "google_drive";
    case "notion":
    case "braino.notion":
      return "notion";
    case "braino.github-source":
      return "github_source";
    case "braino.linear":
      return "linear";
    case "braino.jira":
      return "jira";
    case "braino.confluence":
      return "confluence";
    case "braino.resend":
      return "resend";
    case "braino.openai-compatible-chat":
      return modelProvider?.trim().toLowerCase() === "openrouter" ? "openrouter" : null;
    default:
      return null;
  }
}
const names = {
  slack: "Slack",
  notion: "Notion",
  google_drive: "Google Drive",
  github_source: "GitHub",
  linear: "Linear",
  jira: "Jira",
  confluence: "Confluence",
  resend: "Resend",
  openrouter: "OpenRouter",
};
export function oauthProviderName(provider: string): string | undefined {
  return names[provider as keyof typeof names];
}
export function OAuthFields({
  id,
  modelProvider,
  children,
}: { id: string | undefined; modelProvider?: string; children: ReactNode }) {
  const enabled = useContext(OAuthProviders);
  const t = useT();
  const [manual, setManual] = useState(false);
  const provider = oauthProvider(id, modelProvider);
  if (!provider || !enabled.includes(provider)) return children;
  const name = names[provider];
  return (
    <div className="space-y-2 text-sm">
      {manual ? (
        children
      ) : (
        <>
          <input type="hidden" name="oauth" value={provider} />
          <p>{t("Continue to {provider} to approve access.", { provider: name })}</p>
          {provider === "slack" ? (
            <p className="text-xs text-muted-foreground">
              {t("A Slack admin or owner approves it.")}{" "}
              {t("Invite Braino to the public channels you want to import.")}
            </p>
          ) : null}
          {provider === "google_drive" ? (
            <p className="text-xs text-muted-foreground">
              {t("Choose which files to import in Google Drive.")}
            </p>
          ) : null}
        </>
      )}
      <button
        type="button"
        onClick={() => setManual(!manual)}
        className="text-xs text-primary hover:underline"
      >
        {manual
          ? t("Connect with {provider}", { provider: name })
          : t("Enter credentials manually")}
      </button>
    </div>
  );
}
