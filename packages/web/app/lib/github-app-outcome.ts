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
 * to: `?connected=1`, or `?error=<why>`; and what came of setting up the
 * auditor on the page itself: `?auditor=on` or `?auditor=off`. Null on any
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

/** What came of offering a repository Braino's hook by pull request. */
export interface HookOutcome {
  tone: "connected" | "error";
  /** English with `{repository}`, marked for translation: show it with `t(text, { repository })`. */
  text: string;
  repository: string;
  /** The pull request on GitHub, when there is one to read. */
  pullRequestUrl: string | null;
  /** The repository's GitHub Apps settings, where GitHub shows the App and what it asks to be approved. */
  permissionsUrl: string | null;
}

const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const HOOK_TEXT: Record<string, { tone: HookOutcome["tone"]; text: string }> = {
  opened: {
    tone: "connected",
    text: msg(
      "Braino opened a pull request in {repository} that adds its hook. Merge it so every agent that works there uses this workspace.",
    ),
  },
  current: {
    tone: "connected",
    text: msg("{repository} already has Braino's hook. Nothing to add."),
  },
  empty: {
    tone: "error",
    text: msg(
      "{repository} has no commits yet, so there is nothing to open a pull request against. Add a first commit, then choose Add Braino's hook.",
    ),
  },
  unreadable: {
    tone: "error",
    text: msg(
      "GitHub didn't show {repository}, so no pull request was opened. Try Add Braino's hook again.",
    ),
  },
  // Braino can't read what the installation granted, so it says what a
  // refused write most often means and where GitHub settles it.
  refused: {
    tone: "error",
    text: msg(
      "GitHub refused the pull request that adds Braino's hook to {repository}. The GitHub App needs Contents and Pull requests set to Read and write. Approve them on GitHub, then choose Add Braino's hook.",
    ),
  },
};

/**
 * What came of the pull request that adds Braino's hook, read from the
 * address the GitHub page sent the owner back to: `?hook=<what>&repository=
 * <owner/name>`, with `&pr=<number>` when a pull request is open. Null on any
 * other visit, and on a repository or number that isn't one. Pure.
 */
export function hookOutcome(query: URLSearchParams): HookOutcome | null {
  const found = HOOK_TEXT[query.get("hook") ?? ""];
  const repository = query.get("repository") ?? "";
  if (!found || !REPOSITORY.test(repository)) return null;
  const pr = query.get("pr") ?? "";
  return {
    ...found,
    repository,
    pullRequestUrl: /^[1-9]\d{0,9}$/.test(pr)
      ? `https://github.com/${repository}/pull/${pr}`
      : null,
    permissionsUrl:
      query.get("hook") === "refused"
        ? `https://github.com/${repository}/settings/installations`
        : null,
  };
}
