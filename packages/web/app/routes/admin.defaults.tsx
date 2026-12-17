import { withClient } from "@braino/db";
import { listPluginInstallations } from "@braino/host";
import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import {
  BUILT_IN_PLUGIN_BRANDS,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CatalogPluginLogo,
  PageHeader,
  PageMain,
} from "@braino/ui";
import { Form, Link, redirect, useLoaderData } from "react-router";
import { builtInPluginCopy, needCopy } from "~/lib/built-in-plugins";
import { type ManagedModel, applyManagedModels, operatorUrl } from "~/lib/configured-models.server";
import { loadModelSetup } from "~/lib/model-setup.server";
import {
  NEEDS,
  NEED_PLUGINS,
  type Need,
  PLUGIN_MANIFEST_IDS,
  builtInPluginFor,
  defaultsPath,
} from "~/lib/plugin-catalog";
import { metaTranslator } from "~/locales/catalog";

/**
 * `required`: the workspace cannot work until a provider is chosen.
 * `unset`: nothing is chosen, and the workspace works without it.
 */
type NeedState = "in-use" | "attention" | "required" | "unset";

interface NeedRow {
  need: Need;
  /** The manifest ID of the provider in use. */
  provider: string | null;
  /** The provider's own name, for a plugin the workspace added. */
  name: string | null;
  /** What the provider is set to: a model, or a sender. */
  detail: string | null;
  state: NeedState;
  /**
   * Set when the deployment's environment chooses this model: the names of the
   * settings that do. The row then says where it is changed and offers no choice.
   */
  managed?: ManagedModel["settings"];
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Defaults · Braino") }];
}

export async function loader({ request }: { request: Request }) {
  if (providersManaged()) throw redirect("/admin");
  const setup = await loadModelSetup(request);
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  const installations = await withClient((client) =>
    listPluginInstallations(client, {
      workspaceId: setup.workspace.id,
      userId: setup.userId,
    }),
  );
  const connected = (manifestId: string) =>
    installations.find((item) => item.manifest.id === manifestId && item.enabled);
  const needs: NeedRow[] = NEEDS.map((need) => {
    if (need === "chat" || need === "embedding") {
      const step = setup.steps.find((candidate) => candidate.kind === need);
      const chosen = setup.installed.find((item) => item.kind === need && item.active);
      const managed = setup.managed[need];
      if (managed) {
        // In use only as the environment names it; a model chosen before does not count.
        const asNamed =
          step?.status === "ready" &&
          step.pluginId === managed.pluginId &&
          step.model === managed.model;
        return {
          need,
          provider: managed.pluginId,
          name:
            setup.installed.find((item) => item.pluginId === managed.pluginId)?.name ??
            setup.catalog.find((entry) => entry.id === managed.pluginId)?.name ??
            null,
          detail: managed.model,
          state: asNamed ? "in-use" : "attention",
          managed: managed.settings,
        };
      }
      if (step?.status === "ready") {
        return {
          need,
          provider: step.pluginId,
          name: step.pluginName,
          detail: step.model,
          state: "in-use",
        };
      }
      return chosen
        ? {
            need,
            provider: chosen.pluginId,
            name: chosen.name,
            detail: chosen.configuration.model?.trim() || null,
            state: "attention",
          }
        : { need, provider: null, name: null, detail: null, state: "required" };
    }
    const installation = NEED_PLUGINS[need]
      .map((id) => connected(PLUGIN_MANIFEST_IDS[id]))
      .find(Boolean);
    return installation
      ? {
          need,
          provider: installation.manifest.id,
          name: null,
          detail: installation.configuration.sender?.trim() || null,
          state: "in-use",
        }
      : { need, provider: null, name: null, detail: null, state: "unset" };
  });
  const models = needs.filter((row) => row.need === "chat" || row.need === "embedding");
  return {
    workspace: setup.workspace,
    ready: setup.ready,
    needs,
    /** A model is left for the owner to choose before the workspace works. */
    toChoose: models.some((row) => !row.managed && row.state !== "in-use"),
    /** A model the environment names is not the one in use. */
    managedUnused: models.some((row) => row.managed && row.state !== "in-use"),
    /** Where the deployment is managed, to send people there for what is set outside Braino. */
    operatorUrl: operatorUrl(),
  };
}

/** Tries the models the environment names again, for an owner who was told one is not in use. */
export async function action({ request }: { request: Request }) {
  if (providersManaged()) throw redirect("/admin");
  const setup = await loadModelSetup(request);
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  await applyManagedModels({ now: true });
  return redirect("/admin/defaults");
}

/** A link out of Braino to where whoever runs the deployment manages it. */
function OperatorLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} rel="noreferrer" className="font-semibold text-primary hover:underline">
      {children}
    </a>
  );
}

function NeedLink({ row, operatorUrl }: { row: NeedRow; operatorUrl: string | null }) {
  const t = useT();
  const copy = needCopy(t, row.need);
  const builtIn = row.provider ? builtInPluginFor(row.provider) : null;
  const name = builtIn ? builtInPluginCopy(t, builtIn).name : (row.name ?? row.provider);
  const summary = (
    <>
      <span className="min-w-0 flex-1 basis-56">
        <span className="block text-sm font-semibold">{copy.title}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{copy.description}</span>
        {row.managed ? (
          <span className="mt-1 block text-xs text-muted-foreground">
            {operatorUrl
              ? t.rich(
                  "Set where this Braino is managed, not here. <manage>Change it there</manage>.",
                  {
                    manage: (children) => (
                      <OperatorLink href={operatorUrl}>{children}</OperatorLink>
                    ),
                  },
                )
              : t(
                  "Set in this deployment's environment with {plugin} and {model}. It cannot be changed here.",
                  row.managed,
                )}
          </span>
        ) : null}
      </span>
      {name ? (
        <span className="flex min-w-0 items-center gap-3">
          <CatalogPluginLogo
            brand={builtIn ? BUILT_IN_PLUGIN_BRANDS[builtIn] : undefined}
            name={name}
          />
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{name}</span>
            {row.state === "attention" ? (
              <span className="block text-xs text-destructive">
                {row.managed ? t("Not in use") : t("Needs attention")}
              </span>
            ) : row.detail ? (
              <span className="block break-all font-mono text-xs text-muted-foreground">
                {row.detail}
              </span>
            ) : null}
          </span>
        </span>
      ) : (
        <span
          className={
            row.state === "required"
              ? "neu-well rounded-md px-2 py-1 font-mono text-[11px] text-primary"
              : "font-mono text-xs text-muted-foreground"
          }
        >
          {row.state === "required" ? t("Required") : t("Not set up")}
        </span>
      )}
    </>
  );
  // Nothing to choose for a model the deployment sets, so the row leads nowhere.
  if (row.managed) {
    return <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4">{summary}</div>;
  }
  return (
    <Link
      to={defaultsPath(row.need)}
      className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 text-foreground hover:bg-muted"
    >
      {summary}
      <span aria-hidden="true" className="inline-block text-primary rtl:-scale-x-100">
        {"→"}
      </span>
    </Link>
  );
}

export default function DefaultsPage() {
  const t = useT();
  const data = useLoaderData<typeof loader>();
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={
          <nav
            aria-label={t("Navigation")}
            className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground"
          >
            <Link to="/">{"Braino"}</Link>
            <span aria-hidden>›</span>
            <Link to="/admin">{t("Admin")}</Link>
            <span aria-hidden>›</span>
            <span aria-current="page">{t("Defaults")}</span>
          </nav>
        }
        title={t("Defaults")}
      >
        <p className="text-xs text-muted-foreground">
          {t("Choose the provider Braino uses for each job. You can change any of them later.")}
        </p>
      </PageHeader>
      {!data.ready && data.toChoose ? (
        <Card className="border-primary">
          <CardHeader>
            <CardTitle>{t("Complete AI setup")}</CardTitle>
            <CardDescription>
              {t(
                "Choose a chat model and an embedding model. They may use different providers and credentials.",
              )}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}
      {data.managedUnused ? (
        <Card className="border-destructive">
          <CardHeader>
            <CardTitle>{t("A model this deployment sets is not in use")}</CardTitle>
            <CardDescription>
              {data.operatorUrl
                ? t.rich(
                    "Braino could not put it in use with the settings it was given. They are kept where this Braino is managed. <manage>Check them there</manage>.",
                    {
                      manage: (children) => (
                        <OperatorLink href={data.operatorUrl ?? ""}>{children}</OperatorLink>
                      ),
                    },
                  )
                : t(
                    "Braino could not put it in use with the settings in this deployment's environment. Whoever runs this Braino can check the plugin, the model and the key there.",
                  )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Form method="post">
              <button
                type="submit"
                className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                {t("Try again")}
              </button>
            </Form>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardContent className="p-0">
          <ul className="divide-y divide-border">
            {data.needs.map((row) => (
              <li key={row.need}>
                <NeedLink row={row} operatorUrl={data.operatorUrl} />
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        {t.rich("Sources and other additions are in <extensions>Extensions</extensions>.", {
          extensions: (children) => (
            <Link
              to="/extensions/marketplace"
              className="font-semibold text-primary hover:underline"
            >
              {children}
            </Link>
          ),
        })}
      </p>
    </PageMain>
  );
}
