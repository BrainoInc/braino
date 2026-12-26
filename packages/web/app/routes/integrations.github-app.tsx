import { getPool, withClient } from "@braino/db";
import {
  GithubConnectionError,
  type GithubConnectionSummary,
  connectGithubRepositoryWithPlugin,
  disconnectGithubRepository,
  finishGithubGatewayMigration,
  getSingleWorkspaceState,
  getWorkspaceRole,
  listGithubConnections,
  resolveWorkspaceGithubPlugin,
  setGithubPullRequestAudit,
  syncGithubConnection,
} from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { useState } from "react";
import { Form, Link, redirect, useActionData, useLoaderData, useSearchParams } from "react-router";
import { type HookPullRequestResult, offerHookPullRequest } from "~/lib/connect-repository.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { githubAppOutcome, hookOutcome } from "~/lib/github-app-outcome";
import { pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import {
  brainoPluginGatewayUrl,
  createPluginGatewayState,
} from "~/lib/plugin-gateway-state.server";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

async function githubContext(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw redirect("/");
  const role = await withClient((client) => getWorkspaceRole(client, state.workspace.id, user.id));
  if (role !== "owner") throw new Response("Owner access required", { status: 403 });
  return { user, workspace: state.workspace };
}

function pluginConfiguration() {
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  return { encryptionKey, host };
}

export async function loader({ request }: { request: Request }) {
  const { user, workspace } = await githubContext(request);
  const { encryptionKey, host } = pluginConfiguration();
  const connections = await withClient((client) =>
    listGithubConnections(client, workspace.id, user.id),
  );
  const plugin =
    encryptionKey && host
      ? await resolveWorkspaceGithubPlugin(getPool(), {
          workspaceId: workspace.id,
          encryptionKey,
          host,
        })
      : null;
  const origin = (process.env.BRAINO_PUBLIC_HOST ?? new URL(request.url).origin).replace(
    /\/+$/,
    "",
  );
  let installUrl: string | null = null;
  if (!plugin && encryptionKey && origin.startsWith("https://")) {
    const url = new URL("/v1/providers/github/install", brainoPluginGatewayUrl());
    url.searchParams.set(
      "callback_url",
      new URL("/integrations/github-app/callback", origin).toString(),
    );
    url.searchParams.set(
      "state",
      createPluginGatewayState(
        { provider: "github", userId: user.id, workspaceId: workspace.id },
        encryptionKey,
      ),
    );
    installUrl = url.toString();
  }
  // A workspace brings as many repositories as it connects: the picker offers
  // the rest, and a repository still on a legacy token, to move to the App.
  const brought = new Set(
    connections
      .filter((connection) => connection.active && connection.gatewayConnected)
      .map((connection) => connection.repository.toLowerCase()),
  );
  const repositories = plugin
    ? (await plugin.repositories()).filter(
        (repository) => !brought.has(repository.fullName.toLowerCase()),
      )
    : [];
  return {
    workspace,
    connections,
    repositories,
    connected: Boolean(plugin),
    installUrl,
    secure: origin.startsWith("https://"),
    configured: Boolean(encryptionKey && host),
  };
}

async function requireGithubPlugin(workspaceId: string) {
  const { encryptionKey, host } = pluginConfiguration();
  if (!encryptionKey || !host) {
    throw new GithubConnectionError(
      "The plugin service is not configured.",
      "plugin_unavailable",
      503,
    );
  }
  const plugin = await resolveWorkspaceGithubPlugin(getPool(), {
    workspaceId,
    encryptionKey,
    host,
  });
  if (!plugin) {
    throw new GithubConnectionError(
      "Install the Braino GitHub App first.",
      "github_app_required",
      409,
    );
  }
  return plugin;
}

/**
 * Offers `repository` Braino's hook by pull request and sends the owner back
 * to the page, which says what came of it (lib/github-app-outcome.ts).
 */
async function offerHook(
  request: Request,
  plugin: Awaited<ReturnType<typeof requireGithubPlugin>>,
  workspaceHandle: string,
  repository: string,
  synced: boolean,
) {
  let result: HookPullRequestResult;
  try {
    result = await offerHookPullRequest({
      provider: plugin,
      repository,
      workspaceHandle,
      host: publicOrigin(request),
    });
  } catch {
    // Whatever went wrong, the connection made before this stands.
    result = { ok: false, reason: "unreadable" };
  }
  return hookRedirect(repository, result, synced);
}

function hookRedirect(repository: string, result: HookPullRequestResult, synced: boolean) {
  const query = new URLSearchParams(synced ? { synced: "1" } : {});
  query.set("hook", result.ok ? (result.pullRequest ? "opened" : "current") : result.reason);
  query.set("repository", repository);
  if (result.ok && result.pullRequest) query.set("pr", String(result.pullRequest.number));
  return redirect(`/integrations/github-app?${query}`);
}

/** The key that opens a stored token, so a finished migration can delete the token's webhook. */
function tokenKey(): { encryptionKey?: string } {
  const encryptionKey = pluginSecretsKey();
  return encryptionKey ? { encryptionKey } : {};
}

export async function action({ request }: { request: Request }) {
  const { user, workspace } = await githubContext(request);
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: error.message };
    throw error;
  }
  const intent = text(form, "intent");
  try {
    if (intent === "connect_repository") {
      const plugin = await requireGithubPlugin(workspace.id);
      const connection = await connectGithubRepositoryWithPlugin(withClient, {
        workspaceId: workspace.id,
        userId: user.id,
        repository: text(form, "repository"),
        plugin,
      });
      await syncGithubConnection(withClient, {
        connectionId: connection.id,
        plugin,
        userId: user.id,
      });
      await finishGithubGatewayMigration(withClient, {
        connectionId: connection.id,
        pluginInstallationId: plugin.installation.installationId,
        ...tokenKey(),
      });
      // Connecting a repository adds Braino's hook to it, by a pull request a
      // person merges (Okiemute, 2026-12-25). The connection stands whatever
      // comes of the pull request.
      return offerHook(request, plugin, workspace.handle, connection.repository, true);
    }
    if (intent === "hook_pull_request") {
      const plugin = await requireGithubPlugin(workspace.id);
      const connectionId = text(form, "connection_id");
      const connection = (
        await withClient((client) => listGithubConnections(client, workspace.id, user.id))
      ).find((c) => c.id === connectionId && c.active && c.gatewayConnected);
      if (!connection) {
        throw new GithubConnectionError(
          "Connect the repository through the GitHub App first.",
          "connection_unavailable",
          404,
        );
      }
      return offerHook(request, plugin, workspace.handle, connection.repository, false);
    }
    if (intent === "sync") {
      const plugin = await requireGithubPlugin(workspace.id);
      const connectionId = text(form, "connection_id");
      await syncGithubConnection(withClient, {
        connectionId,
        plugin,
        userId: user.id,
      });
      // A connection whose first App sync failed still holds its token; any
      // later sync that succeeds retires it.
      await finishGithubGatewayMigration(withClient, {
        connectionId,
        pluginInstallationId: plugin.installation.installationId,
        ...tokenKey(),
      });
      return redirect("/integrations/github-app?synced=1");
    }
    if (intent === "audit_on" || intent === "audit_off") {
      // The auditor is its own setup: nothing but the owner's choice here turns it on.
      await setGithubPullRequestAudit(withClient, {
        connectionId: text(form, "connection_id"),
        workspaceId: workspace.id,
        userId: user.id,
        enabled: intent === "audit_on",
      });
      return redirect(`/integrations/github-app?auditor=${intent === "audit_on" ? "on" : "off"}`);
    }
    if (intent === "disconnect") {
      const encryptionKey = pluginSecretsKey();
      if (!encryptionKey) throw new Error("The encryption key is not configured.");
      await disconnectGithubRepository(withClient, {
        connectionId: text(form, "connection_id"),
        userId: user.id,
        encryptionKey,
      });
      return redirect("/integrations/github-app?disconnected=1");
    }
    return { error: "Unsupported action." };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "GitHub operation failed." };
  }
}

export function githubRulesUrl(repository: string): string {
  return `https://github.com/${repository}/settings/rules`;
}

const SMALL_KEY = "neu-button rounded-md px-3 py-2 text-xs font-semibold";

/**
 * The auditor, set up apart from the connection: what it is, whether it is on,
 * and the one confirmation that turns it on or off. GitHub's ruleset decides
 * whether its check blocks merging, so those steps show only once it is on.
 */
function Auditor({ connection }: { connection: GithubConnectionSummary }) {
  const t = useT();
  const [explained, setExplained] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const on = connection.auditPullRequests;
  const explanation = `github-auditor-about-${connection.id}`;
  return (
    <div className="space-y-3 rounded-md border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-semibold">{t("GitHub auditor")}</p>
        <span
          className={on ? "font-mono font-bold text-accent" : "font-mono text-muted-foreground"}
        >
          {on ? t("On") : t("Not set up")}
        </span>
        <button
          type="button"
          aria-expanded={explained}
          aria-controls={explanation}
          onClick={() => setExplained(!explained)}
          className="flex-1 text-start underline underline-offset-4"
        >
          {t("What is this?")}
        </button>
        {confirming ? null : on ? (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className={`${SMALL_KEY} text-destructive`}
          >
            {t("Turn off")}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className={`${SMALL_KEY} bg-primary text-primary-foreground`}
          >
            {t("Set up auditor")}
          </button>
        )}
      </div>
      {explained ? (
        <p id={explanation} className="neu-well rounded-md px-3 py-2 text-muted-foreground">
          {t(
            "The auditor checks every pull request for a Braino brief or record. It adds a Braino check to the pull request, comments with the brief when one is cited, and requests changes when none is. It doesn't block merging unless you add the check to a GitHub ruleset.",
          )}
        </p>
      ) : null}
      {confirming ? (
        <Form method="post" className="space-y-2 border-t pt-3">
          <input type="hidden" name="intent" value={on ? "audit_off" : "audit_on"} />
          <input type="hidden" name="connection_id" value={connection.id} />
          {on ? (
            <p className="text-muted-foreground">
              {t(
                "If a GitHub ruleset requires the Braino check, pull requests will wait for a check that never arrives. Remove that rule first.",
              )}
            </p>
          ) : (
            <>
              <p className="font-semibold">{t("Set up the GitHub auditor")}</p>
              <p className="text-muted-foreground">
                {t("On each pull request in {repository}, Braino will:", {
                  repository: connection.repository,
                })}
              </p>
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                <li>{t("Add a Braino check that passes or fails.")}</li>
                <li>{t("Comment with the brief when one is cited.")}</li>
                <li>{t("Request changes when no brief or record is cited.")}</li>
              </ul>
              <p className="text-muted-foreground">
                {t(
                  "A pull request's first verdict is permanent. You can turn the auditor off at any time.",
                )}
              </p>
            </>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="submit"
              className={
                on
                  ? `${SMALL_KEY} text-destructive`
                  : `${SMALL_KEY} bg-primary text-primary-foreground`
              }
            >
              {on ? t("Turn off auditor") : t("Turn on auditor")}
            </button>
            <button type="button" onClick={() => setConfirming(false)} className={SMALL_KEY}>
              {t("Cancel")}
            </button>
          </div>
        </Form>
      ) : null}
      {on && !confirming ? (
        <div className="space-y-2 border-t pt-3">
          <p className="font-semibold">{t("Require Braino before merging")}</p>
          <p className="text-muted-foreground">
            {t(
              "GitHub controls whether the Braino check blocks merging. Add Braino as a required status check in each repository you want to protect.",
            )}
          </p>
          <ol className="list-decimal space-y-1 ps-5 text-muted-foreground">
            <li>{t("Open the repository's rulesets settings on GitHub.")}</li>
            <li>{t("Edit the branch ruleset that protects the default branch.")}</li>
            <li>{t('Turn on "Require status checks to pass" and add "Braino".')}</li>
            <li>{t('Leave "Require branches to be up to date before merging" off.')}</li>
          </ol>
          <a
            className="neu-button inline-flex rounded-md px-3 py-2 font-semibold"
            href={githubRulesUrl(connection.repository)}
            target="_blank"
            rel="noreferrer"
          >
            {t("Configure in GitHub")}
          </a>
        </div>
      ) : null}
    </div>
  );
}

function Connection({ connection }: { connection: GithubConnectionSummary }) {
  const t = useT();
  return (
    <div className="space-y-3 rounded-md border p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-sm font-semibold">{connection.repository}</p>
          <p className="text-xs text-muted-foreground">
            {connection.gatewayConnected
              ? t("Connected through the Braino GitHub App")
              : t("Personal access token migration required")}
          </p>
          {connection.lastSyncedAt ? (
            <p className="text-xs text-muted-foreground">
              {t("Last synced {when}", {
                when: new Date(connection.lastSyncedAt).toLocaleString(t.locale),
              })}
            </p>
          ) : null}
          {connection.lastError ? (
            <p className="text-xs text-destructive">{connection.lastError}</p>
          ) : null}
        </div>
        {connection.active && connection.gatewayConnected ? (
          <div className="flex flex-wrap gap-2">
            <Form method="post">
              <input type="hidden" name="intent" value="sync" />
              <input type="hidden" name="connection_id" value={connection.id} />
              <button
                type="submit"
                className="neu-button rounded-md px-3 py-2 text-xs font-semibold"
              >
                {t("Sync now")}
              </button>
            </Form>
            {/* Opens the pull request again: after a refusal, or once an earlier one was closed. */}
            <Form method="post">
              <input type="hidden" name="intent" value="hook_pull_request" />
              <input type="hidden" name="connection_id" value={connection.id} />
              <button
                type="submit"
                className="neu-button rounded-md px-3 py-2 text-xs font-semibold"
              >
                {t("Add Braino's hook")}
              </button>
            </Form>
            <Form method="post">
              <input type="hidden" name="intent" value="disconnect" />
              <input type="hidden" name="connection_id" value={connection.id} />
              <button
                type="submit"
                className="neu-button rounded-md px-3 py-2 text-xs font-semibold text-destructive"
              >
                {t("Disconnect")}
              </button>
            </Form>
          </div>
        ) : null}
      </div>
      {connection.active && connection.gatewayConnected ? (
        <Auditor connection={connection} />
      ) : null}
      <div className="flex flex-wrap gap-2 text-xs">
        <Link
          className="neu-button rounded-md px-3 py-2 font-semibold"
          to={`/${connection.issuesCollectionHandle}`}
        >
          {t("GitHub issues")}
        </Link>
        <Link
          className="neu-button rounded-md px-3 py-2 font-semibold"
          to={`/${connection.pullRequestsCollectionHandle}`}
        >
          {t("GitHub pull requests")}
        </Link>
        <Link
          className="neu-button rounded-md px-3 py-2 font-semibold"
          to={`/${connection.codeCollectionHandle}`}
        >
          {t("Codebase")}
        </Link>
      </div>
    </div>
  );
}

export default function GithubAppPage() {
  const t = useT();
  const data = useLoaderData() as Awaited<ReturnType<typeof loader>>;
  const actionData = useActionData() as { error?: string } | undefined;
  // A repository still on a legacy token moves to the App before any other joins.
  const legacy = data.connections.find(
    (connection) => connection.active && !connection.gatewayConnected,
  );
  // What the gateway callback reported when it sent the owner back here.
  const [searchParams] = useSearchParams();
  const outcome = githubAppOutcome(searchParams);
  const hook = hookOutcome(searchParams);
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={
          <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <Link to="/admin">{t("Admin")}</Link>
            <span aria-hidden>›</span>
            <Link to="/integrations">{t("Sources")}</Link>
            <span aria-hidden>›</span>
            <span>{t("GitHub App")}</span>
          </nav>
        }
        title={t("Connect Braino to GitHub")}
      >
        <p className="text-xs text-muted-foreground">
          {t(
            "Install the official Braino GitHub App. GitHub credentials stay in the Braino plugin gateway; this workspace receives only its scoped connection.",
          )}
        </p>
      </PageHeader>

      {outcome ? (
        <p
          role={outcome.tone === "error" ? "alert" : "status"}
          className={
            outcome.tone === "error"
              ? "rounded-md border border-destructive p-3 text-sm text-destructive"
              : "rounded-md border p-3 text-sm"
          }
        >
          {t(outcome.text)}
        </p>
      ) : null}
      {hook ? (
        <p
          role={hook.tone === "error" ? "alert" : "status"}
          className={
            hook.tone === "error"
              ? "rounded-md border border-destructive p-3 text-sm text-destructive"
              : "rounded-md border p-3 text-sm"
          }
        >
          {t(hook.text, { repository: hook.repository })}{" "}
          {hook.pullRequestUrl ? (
            <a
              href={hook.pullRequestUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              {t("View the pull request")}
            </a>
          ) : null}
          {hook.permissionsUrl ? (
            <a
              href={hook.permissionsUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              {t("Open the repository's GitHub Apps settings")}
            </a>
          ) : null}
        </p>
      ) : null}
      {!data.secure ? (
        <p
          role="alert"
          className="rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {t("GitHub requires a public HTTPS address. Set BRAINO_PUBLIC_HOST before connecting.")}
        </p>
      ) : null}
      {!data.configured ? (
        <p
          role="alert"
          className="rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {t("The plugin host and secret key must be configured before connecting GitHub.")}
        </p>
      ) : null}
      {legacy ? (
        <p
          role="alert"
          className="rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {t(
            "Braino no longer syncs {repository} from a personal access token. Install the Braino GitHub App and choose Migrate and sync to resume. Everything already imported is kept, and the first sync brings it up to date.",
            { repository: legacy.repository },
          )}
        </p>
      ) : null}
      {actionData?.error ? (
        <p role="alert" className="text-sm text-destructive">
          {actionData.error}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            {data.connected ? t("GitHub App installed") : t("Install the Braino GitHub App")}
          </CardTitle>
          <CardDescription>
            {t(
              "Choose the repositories Braino may read. In each one Braino opens a pull request that adds its hook, for a person to merge. No personal access token is stored here.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!data.connected && data.installUrl ? (
            <div className="flex flex-wrap items-center gap-4">
              <a
                href={data.installUrl}
                className="neu-button inline-flex rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                {t("Install GitHub App")}
              </a>
              <Link
                to="/integrations/github-app/own"
                className="text-xs underline underline-offset-4"
              >
                {t("Use your own GitHub App instead")}
              </Link>
            </div>
          ) : data.connected && data.repositories.length > 0 ? (
            <Form method="post" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="intent" value="connect_repository" />
              <label className="min-w-64 flex-1 text-xs">
                <span className="mb-1 block text-muted-foreground">{t("Repository")}</span>
                <select
                  name="repository"
                  required
                  defaultValue={legacy?.repository ?? ""}
                  className="w-full rounded-md px-3 py-2 font-mono text-sm"
                >
                  <option value="" disabled>
                    {t("Choose a repository")}
                  </option>
                  {data.repositories.map((repository) => (
                    <option key={repository.fullName} value={repository.fullName}>
                      {repository.fullName}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              >
                {legacy ? t("Migrate and sync") : t("Connect and sync")}
              </button>
            </Form>
          ) : null}
        </CardContent>
      </Card>

      {data.connections.map((connection) => (
        <Connection key={connection.id} connection={connection} />
      ))}
    </PageMain>
  );
}
