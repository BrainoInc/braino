import { useT } from "@braino/shared/i18n/react";
import { type ReactNode, createContext, useContext } from "react";

const Open = createContext(false);

function Guide({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  const open = useContext(Open);
  return (
    <details open={open} className="text-xs leading-relaxed text-muted-foreground">
      <summary className="w-fit cursor-pointer text-primary hover:underline">{title}</summary>
      <ol className="mt-2 list-decimal space-y-1 ps-5">{children}</ol>
      {note ? <p className="mt-2">{note}</p> : null}
    </details>
  );
}

const link = (href: string) => (children: ReactNode) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">
    {children}
  </a>
);

const compatibleProviders = {
  Cerebras: "https://cloud.cerebras.ai/platform/api-keys",
  DeepSeek: "https://platform.deepseek.com/api_keys",
  Fireworks: "https://fireworks.ai/account/api-keys",
  Groq: "https://console.groq.com/keys",
  Mistral: "https://docs.mistral.ai/admin/identity-access/api-keys",
  OpenRouter: "https://openrouter.ai/settings/keys",
  Together: "https://docs.together.ai/docs/administration/api-keys",
  xAI: "https://console.x.ai/",
};

// Use the connector or manifest ID. Display names and credential fields can be
// shared by unrelated integrations, including OAuth and manual imports.
export function CredentialHelp({ provider }: { provider: string | undefined }) {
  const t = useT();
  const keyTitle = (provider: string) => t("How to get your {provider} API key", { provider });
  const tokenTitle = (provider: string) => t("How to get your {provider} token", { provider });
  const paste = <li>{t("Copy the key and paste it into the API key field.")}</li>;
  const modelGuide = (name: string, url: string) => (
    <Guide title={keyTitle(name)}>
      <li>
        {t.rich(
          "Open <settings>{provider} API keys</settings> and create a key for Braino in your project or workspace.",
          {
            provider: name,
            settings: link(url),
          },
        )}
      </li>
      {paste}
    </Guide>
  );

  switch (provider) {
    case "slack":
      return (
        <Guide
          title={t("How to get a Slack bot token")}
          note={t("Braino encrypts the token with this instance’s encryption key.")}
        >
          <li>
            {t.rich("<apps>Create or open a Slack app</apps> for your workspace.", {
              apps: link("https://api.slack.com/apps"),
            })}
          </li>
          <li>
            {t.rich("In OAuth & Permissions, add <scopes></scopes> under Bot Token Scopes.", {
              scopes: () => <code dir="ltr">{"channels:read, channels:history, users:read"}</code>,
            })}
          </li>
          <li>
            {t(
              "Install or reinstall the app, then invite it to each public, non-shared channel you want to import.",
            )}
          </li>
          <li>
            {t.rich(
              "In OAuth & Permissions, copy the Bot User OAuth Token starting with <prefix></prefix> and paste it above.",
              {
                prefix: () => <code dir="ltr">{"xoxb-"}</code>,
              },
            )}
          </li>
        </Guide>
      );
    case "notion":
    case "braino.notion":
      return (
        <Guide title={tokenTitle("Notion")}>
          <li>
            {t.rich(
              "In <settings>Notion connections</settings>, select New connection for your workspace and choose API token as the authentication method.",
              {
                settings: link("https://app.notion.com/developers/connections"),
              },
            )}
          </li>
          <li>
            {t("Enable Read content and select only the pages to import under Content access.")}
          </li>
          <li>{t("Copy the token from Configuration and paste it above.")}</li>
        </Guide>
      );
    case "google_drive":
      return (
        <Guide
          title={t("How to get a Google Drive service account key")}
          note={t(
            "Braino imports Docs, Sheets, Slides and text files and encrypts the private key at rest.",
          )}
        >
          <li>
            {t.rich(
              "Enable the <drive>Google Drive API</drive> and create a <account>service account</account> in the same project.",
              {
                drive: link("https://console.cloud.google.com/apis/library/drive.googleapis.com"),
                account: link("https://console.cloud.google.com/iam-admin/serviceaccounts"),
              },
            )}
          </li>
          <li>
            {t("Under Keys, choose Add key, then Create new key and download the JSON file.")}
          </li>
          <li>
            {t.rich(
              "Give the <email></email> address Viewer access to the files or folders to import.",
              {
                email: () => <code dir="ltr">{"client_email"}</code>,
              },
            )}
          </li>
          <li>{t("Paste the entire JSON file above.")}</li>
        </Guide>
      );
    case "braino.fireflies":
      return (
        <Guide
          title={keyTitle("Fireflies")}
          note={t("Braino imports every meeting this key can access.")}
        >
          <li>
            {t.rich("Open <settings>Fireflies integrations</settings> and select Fireflies API.", {
              settings: link("https://app.fireflies.ai/integrations"),
            })}
          </li>
          {paste}
        </Guide>
      );
    case "braino.linear":
      return (
        <Guide title={keyTitle("Linear")}>
          <li>
            {t.rich("Create a personal API key in <settings>Linear security settings</settings>.", {
              settings: link("https://linear.app/settings/account/security"),
            })}
          </li>
          <li>{t("Choose Read access and limit the key to the teams you want to import.")}</li>
          {paste}
        </Guide>
      );
    case "braino.jira":
    case "braino.confluence":
      return (
        <Guide title={tokenTitle(provider === "braino.jira" ? "Jira" : "Confluence")}>
          <li>
            {t.rich(
              "In <settings>Atlassian security settings</settings>, create an API token without scopes for your site.",
              {
                settings: link("https://id.atlassian.com/manage-profile/security/api-tokens"),
              },
            )}
          </li>
          <li>{t("Use an account with access only to the data you want to import.")}</li>
          <li>{t("Paste the token and enter the email address of the same account.")}</li>
        </Guide>
      );
    case "braino.github-source":
      return (
        <Guide title={tokenTitle("GitHub")}>
          <li>
            {t.rich(
              "Create a <settings>fine-grained personal access token</settings> for the selected repository.",
              {
                settings: link("https://github.com/settings/personal-access-tokens/new"),
              },
            )}
          </li>
          <li>
            {t(
              "Grant read-only access to Issues and Discussions, plus Contents if importing decision records.",
            )}
          </li>
          <li>{t("Generate the token and paste it above.")}</li>
        </Guide>
      );
    case "braino.resend":
      return (
        <Guide title={keyTitle("Resend")}>
          <li>
            {t.rich(
              "Create a key in <settings>Resend</settings> with Sending access for your verified sender domain.",
              {
                settings: link("https://resend.com/api-keys"),
              },
            )}
          </li>
          {paste}
        </Guide>
      );
    case "braino.openai-compatible-chat":
      return (
        <Guide title={t("How to get your model provider’s API key")}>
          <li>
            {t("Create a key with the same provider you entered above.")}
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
              {Object.entries(compatibleProviders).map(([name, href]) => (
                <span key={name}>{link(href)(name)}</span>
              ))}
            </div>
          </li>
          {paste}
        </Guide>
      );
    case "braino.openai-chat":
    case "braino.openai-embedding":
      return modelGuide("OpenAI", "https://platform.openai.com/api-keys");
    case "braino.anthropic-chat":
      return modelGuide("Anthropic", "https://platform.claude.com/settings/keys");
    case "braino.gemini-chat":
      return modelGuide("Gemini", "https://aistudio.google.com/apikey");
    case "braino.voyage-embedding":
      return modelGuide("Voyage AI", "https://dashboard.voyageai.com/");
    default:
      return null;
  }
}

/** The same guide, already open: for a page whose whole purpose is these steps. */
export function CredentialSteps({ provider }: { provider: string | undefined }) {
  return (
    <Open value={true}>
      <CredentialHelp provider={provider} />
    </Open>
  );
}
