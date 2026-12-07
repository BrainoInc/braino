import { withClient } from "@braino/db";
import { listPluginInstallations } from "@braino/host";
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
import { Link, useLoaderData } from "react-router";
import { builtInPluginCopy, needCopy } from "~/lib/built-in-plugins";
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
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Defaults · Braino") }];
}

export async function loader({ request }: { request: Request }) {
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
  return { workspace: setup.workspace, ready: setup.ready, needs };
}

function NeedLink({ row }: { row: NeedRow }) {
  const t = useT();
  const copy = needCopy(t, row.need);
  const builtIn = row.provider ? builtInPluginFor(row.provider) : null;
  const name = builtIn ? builtInPluginCopy(t, builtIn).name : (row.name ?? row.provider);
  return (
    <Link
      to={defaultsPath(row.need)}
      className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 text-foreground hover:bg-muted"
    >
      <span className="min-w-0 flex-1 basis-56">
        <span className="block text-sm font-semibold">{copy.title}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{copy.description}</span>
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
              <span className="block text-xs text-destructive">{t("Needs attention")}</span>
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
      {!data.ready ? (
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
      <Card>
        <CardContent className="p-0">
          <ul className="divide-y divide-border">
            {data.needs.map((row) => (
              <li key={row.need}>
                <NeedLink row={row} />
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
