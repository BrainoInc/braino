import { useT } from "@braino/shared/i18n/react";
import { type ComponentType, type ReactNode, useState } from "react";
import { CollectionLogo } from "./collection-catalog.js";
import { CredentialHelp } from "./credential-help.js";
import { OAuthFields } from "./oauth-fields.js";

export type AppWay =
  | { kind: "source"; integration: string }
  | { kind: "github" }
  | {
      kind: "keys";
      collectionId: string;
      pluginId?: string;
      fields: { name: string; label: string; required: boolean; secret: boolean }[];
    };
export type SetupApp = {
  app: string;
  /** The built-in import connector, independent of the app’s display name. */
  provider?: string;
  fills: string[];
  connected: boolean;
  way: AppWay;
  status?: "synced" | "syncing" | "failed" | "connected";
};

export function AppConnections({
  apps,
  githubHref,
  sourceAction,
  connectHref,
  here,
  next,
  failure,
  FormComponent,
}: {
  apps: SetupApp[];
  githubHref: string;
  sourceAction?: string;
  /** Where an app that needs credentials is connected. Without it the form opens in the row. */
  connectHref?: (collectionId: string) => string;
  here?: string;
  next: ReactNode;
  failure?: { failed: string; runtime: boolean } | undefined;
  FormComponent?: ComponentType<{
    action?: string;
    method: "post";
    className?: string;
    children: ReactNode;
  }>;
}) {
  const Form = FormComponent ?? "form";
  const t = useT();
  const [opened, setOpened] = useState<string | null>(failure?.failed ?? null);
  const left = apps.filter((a) => !a.connected).length;
  const names = new Intl.ListFormat(t.locale, { type: "conjunction" });
  return (
    <>
      {apps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("No apps to connect.")}</p>
      ) : (
        <ul className="space-y-2">
          {apps.map(({ app, provider, fills, connected, way, status }) => (
            <li
              key={way.kind === "keys" ? way.collectionId : app}
              className="neu-surface space-y-3 rounded-md p-3"
            >
              <div className="flex items-center gap-3">
                <CollectionLogo collection={{ app, name: app }} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{app}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {t("Fills {collections}", { collections: names.format(fills) })}
                    {status === "failed" ? (
                      <span className="ms-2 text-destructive">{t("Import failed")}</span>
                    ) : null}
                  </p>
                  {way.kind === "source" && way.integration === "slack" ? (
                    <p className="text-[11px] text-muted-foreground">
                      {t("A Slack admin or owner approves it.")}
                    </p>
                  ) : null}
                </div>
                {connected && status !== "failed" ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                    <span aria-hidden>{"✓"}</span>
                    {status === "syncing"
                      ? t("Importing…")
                      : status === "synced"
                        ? t("Imported")
                        : t("Connected")}
                  </span>
                ) : way.kind === "source" ? (
                  <Form method="post" {...(sourceAction ? { action: sourceAction } : {})}>
                    <input type="hidden" name="intent" value="source" />
                    <input type="hidden" name="integration" value={way.integration} />
                    <input type="hidden" name="next" value={here} />
                    <button
                      type="submit"
                      className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold"
                    >
                      {t("Connect {app}", { app })}
                    </button>
                  </Form>
                ) : way.kind === "github" ? (
                  <a
                    href={githubHref}
                    className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold no-underline"
                  >
                    {t("Set up GitHub")}
                  </a>
                ) : connectHref ? (
                  <a
                    href={connectHref(way.collectionId)}
                    className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold no-underline"
                  >
                    {t("Connect {app}", { app })}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => setOpened(opened === way.collectionId ? null : way.collectionId)}
                    className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold"
                  >
                    {t("Connect {app}", { app })}
                  </button>
                )}
              </div>
              {(!connected || status === "failed") &&
              !connectHref &&
              way.kind === "keys" &&
              opened === way.collectionId ? (
                <Form method="post" className="space-y-2 border-t border-border pt-3">
                  <input type="hidden" name="intent" value="connect" />
                  <input type="hidden" name="app" value={app} />
                  <input type="hidden" name="collectionId" value={way.collectionId} />
                  {way.fields
                    .filter((f) => !f.secret)
                    .map((field) => (
                      <ConnectionField key={field.name} field={field} />
                    ))}
                  {way.fields.some((f) => f.secret) ? (
                    <OAuthFields id={provider ?? way.pluginId}>
                      {way.fields
                        .filter((f) => f.secret)
                        .map((field) => (
                          <ConnectionField key={field.name} field={field} />
                        ))}
                      <CredentialHelp provider={provider ?? way.pluginId} />
                    </OAuthFields>
                  ) : null}
                  {failure?.failed === way.collectionId ? (
                    <p className="text-xs text-destructive">
                      {failure.runtime
                        ? t("Extensions can't run on this server yet.")
                        : t("{app} couldn't be connected. Check the key and try again.", {
                            app,
                          })}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    className="neu-button bg-primary text-primary-foreground hover:opacity-90 rounded-md px-3 py-1.5 text-xs font-semibold"
                  >
                    {t("Connect and import")}
                  </button>
                </Form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
        <span className="me-auto empty:hidden text-[11px] text-muted-foreground">
          {!apps.length
            ? null
            : left > 0
              ? t(
                  "{count, plural, one {# app left. You can connect it later from its collection.} other {# apps left. You can connect them later from their collections.}}",
                  { count: left },
                )
              : t("Imports keep going after you leave.")}
        </span>
        {next}
      </footer>
    </>
  );
}

export function ConnectionField({
  field,
}: { field: Extract<AppWay, { kind: "keys" }>["fields"][number] }) {
  const t = useT();
  return (
    <label className="block text-xs">
      <span className="mb-1 flex items-center gap-1.5 text-muted-foreground">{t(field.label)}</span>
      <input
        name={field.name}
        type={field.secret ? "password" : "text"}
        required={field.required}
        autoComplete="off"
        className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}
