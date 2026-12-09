import { msg } from "@braino/shared/i18n";

/** What the GitHub App page says atop itself, and whether it went well. */
export interface GithubAppOutcome {
  tone: "connected" | "error";
  /** English, marked for translation: show it with `t(text)`. */
  text: string;
}

const SETUP_FAILED = msg("GitHub setup didn't complete. Install the GitHub App again.");

/** Why the callback refused, by the `error` it came back with. */
const REFUSALS: Record<string, string> = {
  state: msg(
    "The install link expired or was opened by someone else. Install the GitHub App again.",
  ),
  "plugin-service": msg("Extensions can't run on this server yet."),
};

/**
 * What came of installing the GitHub App, read from the address the gateway
 * callback (routes/integrations.github-app.callback.ts) sent the owner back
 * to: `?connected=1`, or `?error=<why>`; and what came of saving the
 * auditor's checkbox on the page itself: `?auditor=on` or `?auditor=off`. Null on any
 * other visit. Pure.
 */
export function githubAppOutcome(query: URLSearchParams): GithubAppOutcome | null {
  const error = query.get("error");
  if (error !== null) return { tone: "error", text: REFUSALS[error] ?? SETUP_FAILED };
  if (query.get("connected") === "1") {
    return {
      tone: "connected",
      text: msg("The GitHub App is installed. Choose a repository below."),
    };
  }
  const auditor = query.get("auditor");
  if (auditor === "on") {
    return {
      tone: "connected",
      text: msg("The GitHub auditor is on. It checks pull requests from now on."),
    };
  }
  if (auditor === "off") {
    return { tone: "connected", text: msg("The GitHub auditor is off.") };
  }
  return null;
}
