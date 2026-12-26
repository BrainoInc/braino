import { withClient } from "@braino/db";
import { getSingleWorkspaceState, getWorkspaceRole } from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { useState } from "react";
import { Link, redirect } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import {
  OWN_APP_EVENTS,
  gatewayOrigin,
  ownAppAddresses,
  ownAppPermissions,
} from "~/lib/own-github-app";

/** The gateway's published image; a team runs its own copy of it. */
const GATEWAY_IMAGE = "ghcr.io/brainoinc/plugin-gateway";

export async function loader({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw redirect("/");
  const role = await withClient((client) => getWorkspaceRole(client, state.workspace.id, user.id));
  if (role !== "owner") throw new Response("Owner access required", { status: 403 });
  return null;
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex gap-3 border-t pt-4 first:border-t-0 first:pt-0">
      <span className="w-4 shrink-0 font-mono font-bold text-primary">{number}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-semibold">{title}</p>
        {children}
      </div>
    </li>
  );
}

function Value({ children }: { children: React.ReactNode }) {
  return (
    <code className="neu-well block break-all rounded-md px-3 py-2 font-mono text-xs">
      {children}
    </code>
  );
}

/**
 * How a team connects Braino through a GitHub App of its own: its keys stay on
 * a gateway it runs, and it decides whether the App may do what the auditor
 * needs. The page only explains; nothing here changes this deployment.
 */
export default function OwnGithubAppPage() {
  const t = useT();
  const [auditor, setAuditor] = useState(false);
  // On unless the team turns it off: connecting a repository offers it Braino's hook.
  const [hook, setHook] = useState(true);
  const [typed, setTyped] = useState("");
  const origin = gatewayOrigin(typed);
  const addresses = ownAppAddresses(origin ?? "https://<gateway>");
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
            <Link to="/integrations/github-app">{t("GitHub App")}</Link>
            <span aria-hidden>›</span>
            <span>{t("Your own App")}</span>
          </nav>
        }
        title={t("Use your own GitHub App")}
      >
        <p className="text-xs text-muted-foreground">
          {t(
            "Your App, your keys. GitHub credentials stay on a gateway you run, and you choose which permissions the App has.",
          )}
        </p>
      </PageHeader>

      <Card>
        <CardHeader>
          <CardTitle>{t("What should your App be able to do?")}</CardTitle>
          <CardDescription>
            {t("The permissions in step 2 follow what you choose here.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="neu-button flex items-start gap-3 rounded-md p-3 text-sm">
            <input type="checkbox" checked disabled className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="space-y-0.5">
              <span className="block font-semibold text-foreground">
                {t("Bring in code, issues and pull requests")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t("Read-only. Always included.")}
              </span>
            </span>
          </label>
          <label className="neu-button flex items-start gap-3 rounded-md p-3 text-sm">
            <input
              type="checkbox"
              checked={auditor}
              onChange={(event) => setAuditor(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            />
            <span className="space-y-0.5">
              <span className="block font-semibold text-foreground">
                {t("Run the GitHub auditor")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t("Adds write access to checks and pull requests.")}
              </span>
            </span>
          </label>
          <label className="neu-button flex items-start gap-3 rounded-md p-3 text-sm">
            <input
              type="checkbox"
              checked={hook}
              onChange={(event) => setHook(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            />
            <span className="space-y-0.5">
              <span className="block font-semibold text-foreground">
                {t("Add Braino's hook to connected repositories")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t(
                  "Braino opens a pull request with its hook for a person to merge. Adds write access to contents and pull requests.",
                )}
              </span>
            </span>
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-4">
          <ol className="space-y-4 text-xs">
            <Step number={1} title={t("Run the Braino plugin gateway")}>
              <p className="text-muted-foreground">
                {t(
                  "The gateway is one container with its own PostgreSQL database, on a public HTTPS address. It holds your App's private key; Braino never sees it.",
                )}
              </p>
              <Value>{GATEWAY_IMAGE}</Value>
              <label className="block">
                <span className="mb-1 block text-muted-foreground">
                  {t("Your gateway's address")}
                </span>
                <input
                  type="url"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  placeholder={"https://gateway.example.com"}
                  className="w-full rounded-md px-3 py-2 font-mono text-sm"
                />
              </label>
              {typed.trim() && !origin ? (
                <p className="text-destructive">
                  {t("Enter a public HTTPS address. GitHub only delivers to one.")}
                </p>
              ) : null}
            </Step>
            <Step number={2} title={t("Create the App on GitHub")}>
              <p className="text-muted-foreground">
                {t(
                  "In your organization's settings, open Developer settings, then GitHub Apps, then New GitHub App. Set these and leave the rest as GitHub has it.",
                )}
              </p>
              <dl className="space-y-2">
                <div>
                  <dt className="text-muted-foreground">
                    {t("Setup URL, with Redirect on update turned on")}
                  </dt>
                  <dd>
                    <Value>{addresses.setup}</Value>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {t("Webhook URL, with a secret you generate")}
                  </dt>
                  <dd>
                    <Value>{addresses.webhook}</Value>
                  </dd>
                </div>
              </dl>
              <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
                <li>{t("Turn on Request user authorization (OAuth) during installation.")}</li>
                <li>
                  {t("Subscribe to these events: {events}.", {
                    events: OWN_APP_EVENTS.join(", "),
                  })}
                </li>
                <li>{t("Allow installing it only on this account.")}</li>
              </ul>
              <p className="font-semibold">{t("Repository permissions")}</p>
              <ul className="space-y-1">
                {ownAppPermissions(auditor, hook).map((permission) => (
                  <li key={permission.name} className="flex gap-3">
                    <span className="w-32 shrink-0 font-mono">{permission.name}</span>
                    <span className="text-muted-foreground">{t(permission.access)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground">
                {t("When the App exists, generate a client secret and a private key.")}
              </p>
            </Step>
            <Step number={3} title={t("Give the gateway the App's credentials")}>
              <p className="text-muted-foreground">
                {t("Set these on the gateway, then restart it.")}
              </p>
              <Value>
                {
                  "GITHUB_APP_ID GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET GITHUB_PRIVATE_KEY GITHUB_WEBHOOK_SECRET"
                }
              </Value>
            </Step>
            <Step number={4} title={t("Point Braino at your gateway")}>
              <p className="text-muted-foreground">
                {t(
                  "Set this on Braino and restart it. Then install your App from the GitHub page, the same way as the official one.",
                )}
              </p>
              <Value>{`BRAINO_PLUGIN_GATEWAY_URL=${origin ?? "https://<gateway>"}`}</Value>
              <Link
                to="/integrations/github-app"
                className="neu-button inline-flex rounded-md px-3 py-2 font-semibold"
              >
                {t("Back to the GitHub page")}
              </Link>
            </Step>
          </ol>
        </CardContent>
      </Card>
    </PageMain>
  );
}
