import { describe, expect, it } from "vitest";
import { githubAppOutcome, hookOutcome } from "../github-app-outcome";

const outcome = (query: string) => githubAppOutcome(new URLSearchParams(query));

describe("what came of installing the GitHub App", () => {
  it("says nothing on a page the callback didn't send the owner to", () => {
    expect(outcome("")).toBeNull();
    expect(outcome("synced=1")).toBeNull();
  });

  it("says the App is installed and what to do next", () => {
    expect(outcome("connected=1")).toEqual({
      tone: "connected",
      text: "The GitHub App is installed. Choose a repository below.",
    });
  });

  it("says the install link expired when the callback refused its state", () => {
    expect(outcome("error=state")).toEqual({
      tone: "error",
      text: "The install link expired or was opened by someone else. Install the GitHub App again.",
    });
  });

  it("says extensions can't run when the plugin service isn't configured", () => {
    expect(outcome("error=plugin-service")).toEqual({
      tone: "error",
      text: "Extensions can't run on this server yet.",
    });
  });

  it("says the setup didn't complete for every other refusal, known or not", () => {
    const text = "GitHub setup didn't complete. Install the GitHub App again.";
    for (const code of ["gateway", "exchange", "plugin-missing", "configuration_invalid", ""]) {
      expect(outcome(`error=${code}`), code).toEqual({ tone: "error", text });
    }
  });

  it("puts a refusal before a stale connected mark", () => {
    expect(outcome("connected=1&error=exchange")?.tone).toBe("error");
  });

  it("says what came of setting up the auditor", () => {
    expect(outcome("auditor=on")).toEqual({
      tone: "connected",
      text: "The GitHub auditor is on. It checks pull requests from now on.",
    });
    expect(outcome("auditor=off")).toEqual({
      tone: "connected",
      text: "The GitHub auditor is off.",
    });
  });
});

// Okiemute, 2026-12-25: connecting a repository adds Braino's hook by pull request.
describe("what came of the pull request that adds Braino's hook", () => {
  const hook = (query: string) => hookOutcome(new URLSearchParams(query));

  it("says nothing on a visit the page didn't send the owner to", () => {
    expect(hook("")).toBeNull();
    expect(hook("synced=1")).toBeNull();
    expect(hook("hook=opened")).toBeNull();
    expect(hook("hook=nonsense&repository=acme/site")).toBeNull();
  });

  it("links the pull request it opened", () => {
    expect(hook("hook=opened&repository=acme/site&pr=12")).toEqual({
      tone: "connected",
      text: "Braino opened a pull request in {repository} that adds its hook. Merge it so every agent that works there uses this workspace.",
      repository: "acme/site",
      pullRequestUrl: "https://github.com/acme/site/pull/12",
      permissionsUrl: null,
    });
  });

  it("says so when the repository holds every file already", () => {
    expect(hook("hook=current&repository=acme/site")).toMatchObject({
      tone: "connected",
      pullRequestUrl: null,
    });
  });

  it("names the permissions and where GitHub settles them when a write is refused", () => {
    const refused = hook("hook=refused&repository=acme/site");
    expect(refused?.tone).toBe("error");
    expect(refused?.text).toContain("Contents and Pull requests set to Read and write");
    expect(refused?.permissionsUrl).toBe("https://github.com/acme/site/settings/installations");
  });

  it("never builds a link from a repository or number that isn't one", () => {
    expect(hook("hook=opened&repository=acme/site/../x&pr=1")).toBeNull();
    expect(hook("hook=opened&repository=evil.example%2F%3Fx&pr=1")).toBeNull();
    expect(hook("hook=opened&repository=acme/site&pr=1%2F..%2Fx")?.pullRequestUrl).toBeNull();
    expect(hook("hook=opened&repository=acme/site&pr=0")?.pullRequestUrl).toBeNull();
  });
});
