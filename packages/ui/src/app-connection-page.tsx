import { useT } from "@braino/shared/i18n/react";
import { type ComponentType, type ReactNode, useContext, useId, useState } from "react";
import { ConnectionField, type SetupApp } from "./app-connections.js";
import { classes } from "./classes.js";
import { CollectionLogo } from "./collection-catalog.js";
import { CredentialSteps } from "./credential-help.js";
import { OAuthProviders, oauthProvider, oauthProviderName } from "./oauth-fields.js";

type Keys = Extract<SetupApp["way"], { kind: "keys" }>;

/**
 * One app's connection on a page of its own. Where Braino's connection service
 * covers the app, the person chooses between it and credentials of their own;
 * elsewhere only the credentials form shows.
 */
export function AppConnectionPage({
  app,
  back,
  failure,
  FormComponent,
}: {
  app: SetupApp & { way: Keys };
  /** Where Cancel leads. */
  back: string;
  failure?: { failed: string; runtime: boolean } | undefined;
  FormComponent?: ComponentType<{ method: "post"; className?: string; children: ReactNode }>;
}) {
  const Form = FormComponent ?? "form";
  const t = useT();
  const group = useId();
  const enabled = useContext(OAuthProviders);
  const id = app.provider ?? app.way.pluginId;
  const provider = oauthProvider(id);
  const offered = provider && enabled.includes(provider) ? provider : null;
  const failed = failure?.failed === app.way.collectionId;
  const [own, setOwn] = useState(!offered || failed);
  const name = (offered && oauthProviderName(offered)) || app.app;
  const collections = new Intl.ListFormat(t.locale, { type: "conjunction" }).format(app.fills);
  const settings = app.way.fields.filter((f) => !f.secret);
  const secrets = app.way.fields.filter((f) => f.secret);
  const hidden = (
    <>
      <input type="hidden" name="intent" value="connect" />
      <input type="hidden" name="app" value={app.app} />
      <input type="hidden" name="collectionId" value={app.way.collectionId} />
    </>
  );
  const cancel = (
    <a href={back} className="text-sm text-primary hover:underline">
      {t("Cancel")}
    </a>
  );
  const submit =
    "neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90";
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        <CollectionLogo collection={{ app: app.app, name: app.app }} large />
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("Connect {app}", { app: app.app })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("Fills {collections}", { collections })}
          </p>
        </div>
      </header>

      {offered ? (
        <fieldset className="space-y-3">
          <legend className="mb-3 text-sm font-semibold">{t("How do you want to connect?")}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice
              name={group}
              checked={!own}
              onChange={() => setOwn(false)}
              title={t("Use Braino's connection")}
              badge={t("Recommended")}
            >
              {t("One approval in {provider}. Nothing to create or paste.", { provider: name })}
            </Choice>
            <Choice
              name={group}
              checked={own}
              onChange={() => setOwn(true)}
              title={
                offered === "slack" ? t("Use your own Slack app") : t("Use your own credentials")
              }
            >
              {offered === "slack"
                ? t("Create an app in your Slack workspace and paste its bot token.")
                : t("Create them in {provider} and paste them here.", { provider: name })}
            </Choice>
          </div>
        </fieldset>
      ) : null}

      {offered && !own ? (
        <Form method="post" className="neu-surface space-y-4 rounded-md p-5">
          {hidden}
          <input type="hidden" name="oauth" value={offered} />
          {settings.map((field) => (
            <ConnectionField key={field.name} field={field} />
          ))}
          <p className="text-sm">
            {t("Continue to {provider} to approve access.", { provider: name })}
          </p>
          {offered === "slack" ? (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">{t("What Braino can do in Slack")}</h2>
              <ul className="list-disc space-y-1 ps-5 text-sm leading-relaxed">
                <li>{t("List public channels")}</li>
                <li>{t("Read messages in public channels")}</li>
                <li>{t("See people's names")}</li>
                <li>{t("Answer your team's questions in Slack")}</li>
              </ul>
            </div>
          ) : null}
          {offered === "slack" ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("A Slack admin or owner approves it.")}{" "}
              {t("Invite Braino to the public channels you want to import.")}
            </p>
          ) : null}
          {offered === "google_drive" ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("Choose which files to import in Google Drive.")}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <button type="submit" className={submit}>
              {t("Continue to {provider}", { provider: name })}
            </button>
            {cancel}
          </div>
        </Form>
      ) : (
        <Form method="post" className="neu-surface space-y-4 rounded-md p-5">
          {hidden}
          {settings.map((field) => (
            <ConnectionField key={field.name} field={field} />
          ))}
          {secrets.map((field) => (
            <ConnectionField key={field.name} field={field} />
          ))}
          {/* The steps end with "paste it above", so they follow the fields. */}
          <CredentialSteps provider={id} />
          {failed ? (
            <p role="alert" className="text-xs text-destructive">
              {failure?.runtime
                ? t("Extensions can't run on this server yet.")
                : t("{app} couldn't be connected. Check the key and try again.", { app: app.app })}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <button type="submit" className={submit}>
              {t("Connect and import")}
            </button>
            {cancel}
          </div>
        </Form>
      )}
    </div>
  );
}

function Choice({
  name,
  checked,
  onChange,
  title,
  badge,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  badge?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={classes(
        "flex cursor-pointer items-start gap-3 rounded-md border-2 p-4 focus-within:ring-2 focus-within:ring-primary/40",
        checked ? "border-primary" : "border-border",
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-1" />
      <span className="min-w-0 space-y-1">
        <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {title}
          {badge ? (
            <span className="rounded-sm bg-primary px-1.5 py-0.5 font-mono text-[11px] font-normal text-primary-foreground">
              {badge}
            </span>
          ) : null}
        </span>
        <span className="block text-xs leading-relaxed text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}
