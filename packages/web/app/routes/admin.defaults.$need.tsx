import { withClient } from "@braino/db";
import {
  PluginInstallationError,
  connectWorkspaceEmailPlugin,
  listPluginInstallations,
  removePluginInstallation,
} from "@braino/host";
import { providersManaged } from "@braino/host/marketplace";
import {
  ModelPluginVerificationError,
  activateWorkspaceModelPlugin,
  installWorkspaceModelPlugin,
  verifyWorkspaceModelPlugin,
} from "@braino/host/model-plugins";
import { useT } from "@braino/shared/i18n/react";
import {
  BUILT_IN_PLUGIN_BRANDS,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CatalogPluginLogo,
  CredentialHelp,
  OAuthFields,
  PageHeader,
  PageMain,
} from "@braino/ui";
import { Form, Link, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import { builtInPluginCopy, needCopy } from "~/lib/built-in-plugins";
import { bundledModelPlugin, bundledPlugin } from "~/lib/bundled-model-plugins.server";
import { cn } from "~/lib/cn";
import { getCurrentUser } from "~/lib/current-user.server";
import { beginOAuth } from "~/lib/integration-oauth.server";
import { marketplaceUrl } from "~/lib/marketplace";
import { type InstalledModelPlugin, MODEL_CAPABILITY } from "~/lib/model-plugin-catalog";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import {
  type EmailPluginPageId,
  type ModelPluginPageId,
  NEED_PLUGINS,
  type Need,
  PLUGIN_MANIFEST_IDS,
  type PluginPageId,
  builtInPluginFor,
  defaultsPath,
  needFrom,
} from "~/lib/plugin-catalog";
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
import { metaTranslator, requestTranslator } from "~/locales/catalog";

type Params = { need?: string };
type ModelNeed = "chat" | "embedding";
type Translator = Awaited<ReturnType<typeof requestTranslator>>;

/** `in-use`: what the workspace uses now. `saved`: set up earlier and kept. */
type OptionState = "in-use" | "saved" | "attention" | "available";

/** One provider that can meet the need: built in, or a plugin the workspace added. */
interface ProviderOption {
  /** The built-in plugin's ID, or the manifest ID of a plugin the workspace added. */
  id: string;
  builtIn: PluginPageId | null;
  /** The name of an added plugin; a built-in one is named where it is shown. */
  name: string | null;
  state: OptionState;
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function isModelNeed(need: Need): need is ModelNeed {
  return need === "chat" || need === "embedding";
}

function modelState(installed: InstalledModelPlugin | undefined): OptionState {
  if (!installed) return "available";
  if (installed.active) return "in-use";
  return installed.verified ? "saved" : "attention";
}

async function needContext(request: Request, params: Params) {
  const need = needFrom(params.need);
  if (!need) throw new Response("Not found", { status: 404 });
  if (providersManaged() && need !== "team-chat") throw redirect("/admin");
  const setup = await loadModelSetup(request);
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  // A model the deployment's environment sets is changed there; Defaults says so.
  if (isModelNeed(need) && setup.managed[need]) throw redirect("/admin/defaults");
  const installations = await withClient((client) =>
    listPluginInstallations(client, {
      workspaceId: setup.workspace.id,
      userId: setup.userId,
    }),
  );
  const connected = (id: PluginPageId) =>
    installations.filter((item) => item.manifest.id === PLUGIN_MANIFEST_IDS[id] && item.enabled);
  const options: ProviderOption[] = isModelNeed(need)
    ? [
        // Only the providers this deployment's bundle carries can be set up.
        ...NEED_PLUGINS[need]
          .filter((id) => setup.catalog.some((entry) => entry.id === PLUGIN_MANIFEST_IDS[id]))
          .map((id) => ({
            id,
            builtIn: id,
            name: null,
            state: modelState(
              setup.installed.find((item) => item.pluginId === PLUGIN_MANIFEST_IDS[id]),
            ),
          })),
        ...setup.installed
          .filter((item) => item.kind === need && !builtInPluginFor(item.pluginId))
          .map((item) => ({
            id: item.pluginId,
            builtIn: null,
            name: item.name,
            state: modelState(item),
          })),
      ]
    : NEED_PLUGINS[need].map((id) => ({
        id,
        builtIn: id,
        name: null,
        state: connected(id).length > 0 ? ("in-use" as const) : ("available" as const),
      }));
  return { need, setup, installations, options, connected };
}

type NeedContext = Awaited<ReturnType<typeof needContext>>;

/** The provider in use for a model need, when it is not the one being chosen. */
function replaced(context: NeedContext, manifestId: string): InstalledModelPlugin | undefined {
  return context.setup.installed.find(
    (item) => item.kind === context.need && item.active && item.pluginId !== manifestId,
  );
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Defaults · Braino") }];
}

export async function loader({ request, params }: { request: Request; params: Params }) {
  const context = await needContext(request, params);
  const { need, setup, options } = context;
  const url = new URL(request.url);
  const asked = url.searchParams.get("provider");
  const preselected = isModelNeed(need)
    ? setup.steps.find((step) => step.kind === need)?.pluginId
    : null;
  const option =
    options.find((candidate) => candidate.id === asked) ??
    options.find((candidate) => candidate.state === "in-use") ??
    options.find(
      (candidate) => candidate.builtIn && PLUGIN_MANIFEST_IDS[candidate.builtIn] === preselected,
    ) ??
    options[0];
  return {
    need,
    hosted: providersManaged(),
    workspace: setup.workspace,
    ready: providersManaged() || setup.ready,
    saved: url.searchParams.get("saved") === "1",
    options,
    origin: publicOrigin(request),
    selected: await selection(request, context, option),
  };
}

async function selection(request: Request, context: NeedContext, option?: ProviderOption) {
  const { need, setup } = context;
  if (!option) return { type: "none" as const };

  if (isModelNeed(need)) {
    const manifestId = option.builtIn ? PLUGIN_MANIFEST_IDS[option.builtIn] : option.id;
    const installed = setup.installed.find((candidate) => candidate.pluginId === manifestId);
    const entry = setup.catalog.find((candidate) => candidate.id === manifestId);
    const shared = {
      kind: need,
      active: installed?.active ?? false,
      verified: installed?.verified ?? false,
      // Another provider is in use, and choosing this one takes its place.
      replaces: Boolean(replaced(context, manifestId)),
    };
    if (!option.builtIn || !entry) {
      return {
        type: "added" as const,
        id: option.id,
        name: option.name ?? option.id,
        model: installed?.configuration.model?.trim() || null,
        ...shared,
      };
    }
    return {
      type: "model" as const,
      id: option.builtIn as ModelPluginPageId,
      installed: Boolean(installed),
      ...shared,
      setting: {
        kind: need,
        model: installed?.configuration.model?.trim() || entry.defaultModel,
        suggestedModels: entry.suggestedModels,
        requiredSecrets: entry.requiredSecrets,
        storedSecrets: [...(installed?.secretNames ?? [])],
      },
    };
  }

  if (need === "team-chat") {
    const enabled = context.connected("slack");
    const origin = (process.env.BRAINO_PUBLIC_HOST ?? new URL(request.url).origin).replace(
      /\/+$/,
      "",
    );
    const stateSecret = pluginSecretsKey();
    let installUrl: string | null = null;
    if (enabled.length === 0 && stateSecret && origin.startsWith("https://")) {
      const url = new URL("/v1/providers/slack/install", brainoPluginGatewayUrl());
      url.searchParams.set(
        "callback_url",
        new URL("/integrations/slack-app/callback", origin).toString(),
      );
      url.searchParams.set(
        "state",
        createPluginGatewayState(
          { provider: "slack", userId: setup.userId, workspaceId: setup.workspace.id },
          stateSecret,
        ),
      );
      installUrl = url.toString();
    }
    return {
      type: "slack" as const,
      id: "slack" as const,
      installed: enabled.length > 0,
      installUrl,
      secure: origin.startsWith("https://"),
      configured: Boolean(stateSecret),
    };
  }

  const user = await getCurrentUser(request);
  const email = {
    configured: Boolean(pluginSecretsKey() && pluginHostConnection()),
    ownerEmail: user?.email ?? "",
  };
  if (option.builtIn === "smtp") {
    const settings = context.connected("smtp")[0]?.configuration;
    return {
      type: "smtp" as const,
      id: "smtp" as const,
      installed: Boolean(settings),
      sender: settings?.sender ?? "",
      server: settings ? `${settings.host}:${settings.port}` : "",
      ...email,
    };
  }
  const enabled = context.connected("resend");
  return {
    type: "resend" as const,
    id: "resend" as const,
    installed: enabled.length > 0,
    sender: enabled[0]?.configuration.sender ?? "",
    server: "",
    ...email,
  };
}

async function removeProvider(context: NeedContext, id: PluginPageId, t: Translator) {
  const manifestId = PLUGIN_MANIFEST_IDS[id];
  for (const installation of context.installations) {
    if (installation.manifest.id !== manifestId) continue;
    try {
      await withClient((client) =>
        removePluginInstallation(client, {
          encryptionKey: pluginSecretsKey(),
          workspaceId: context.setup.workspace.id,
          userId: context.setup.userId,
          installationId: installation.id,
        }),
      );
    } catch (error) {
      if (error instanceof PluginInstallationError && error.code === "active_plugin_removal") {
        return { error: t("Choose another provider before removing this one.") };
      }
      throw error;
    }
  }
  return redirect(defaultsPath(context.need, id));
}

async function putInUse(context: NeedContext, kind: ModelNeed, installationId: string) {
  await withClient((client) =>
    activateWorkspaceModelPlugin(client, {
      workspaceId: context.setup.workspace.id,
      userId: context.setup.userId,
      capability: MODEL_CAPABILITY[kind],
      installationId,
    }),
  );
}

/** Saves a built-in provider's settings, tests it, and puts it in use. */
async function chooseBuiltInModel(
  id: ModelPluginPageId,
  kind: ModelNeed,
  context: NeedContext,
  form: FormData,
  t: Translator,
) {
  const apiKey = text(form, "api_key");
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  if (!encryptionKey)
    return { error: t("DOCO_ENCRYPTION_KEY must contain at least 32 characters.") };
  if (!host) return { error: t("The plugin service is not configured.") };

  try {
    const manifestId = PLUGIN_MANIFEST_IDS[id];
    const bundled = await bundledModelPlugin(manifestId);
    if (!bundled) return { error: t("This provider is not included in this Braino image.") };
    const model = text(form, "model");
    if (!model) return { error: t("Choose a model.") };
    const installed = context.setup.installed.find((item) => item.pluginId === manifestId);
    const needsKey = bundled.entry.requiredSecrets.includes("api_key");
    if (needsKey && !apiKey && !installed?.secretNames.includes("api_key")) {
      return { error: t("Enter this provider's API key.") };
    }
    const installation = await withClient((client) =>
      installWorkspaceModelPlugin(client, {
        workspaceId: context.setup.workspace.id,
        userId: context.setup.userId,
        capability: MODEL_CAPABILITY[kind],
        plugin: {
          manifest: bundled.manifest,
          component: bundled.component,
          configuration: { model },
          ...(needsKey && apiKey ? { secrets: { api_key: apiKey }, encryptionKey } : {}),
        },
      }),
    );
    await withClient((client) =>
      verifyWorkspaceModelPlugin(client, {
        workspaceId: context.setup.workspace.id,
        installationId: installation.id,
        capability: MODEL_CAPABILITY[kind],
        encryptionKey,
        host,
      }),
    );
    await putInUse(context, kind, installation.id);
  } catch (error) {
    if (error instanceof ModelPluginVerificationError) {
      return {
        error:
          error.kind === "chat"
            ? t(
                "Braino could not get an answer from this provider. Check the model and connection.",
              )
            : t("Braino could not search with this provider. Check the model and connection."),
      };
    }
    if (error instanceof PluginInstallationError) {
      return { error: t("Braino could not set up this provider.") };
    }
    throw error;
  }
  return redirect(`${defaultsPath(kind, id)}&saved=1`);
}

/** Puts a plugin the workspace added in use. Its settings stay on its own page. */
async function chooseAddedModel(
  option: ProviderOption,
  kind: ModelNeed,
  context: NeedContext,
  t: Translator,
) {
  const installed = context.setup.installed.find((item) => item.pluginId === option.id);
  const unready = { error: t("Set up and test this extension in Extensions before using it.") };
  if (!installed?.verified) return unready;
  try {
    await putInUse(context, kind, installed.installationId);
  } catch (error) {
    if (error instanceof PluginInstallationError) return unready;
    throw error;
  }
  return redirect(`${defaultsPath(kind, option.id)}&saved=1`);
}

const SMTP_SECURITY = ["starttls", "tls", "none"] as const;

/** What a built-in email provider is told, read from the form that connects it. */
function emailSettings(
  id: EmailPluginPageId,
  form: FormData,
  t: Translator,
):
  | {
      configuration: Record<string, string>;
      secrets: Record<string, string>;
      verificationRecipient: string;
    }
  | { error: string } {
  const sender = text(form, "sender");
  const verificationRecipient = text(form, "verification_recipient");
  if (id === "resend") {
    const apiKey = text(form, "api_key");
    if (!sender || !apiKey || !verificationRecipient) {
      return { error: t("Sender, API key, and test recipient are required.") };
    }
    return { configuration: { sender }, secrets: { api_key: apiKey }, verificationRecipient };
  }
  const host = text(form, "host");
  const port = text(form, "port");
  const security = text(form, "security");
  const username = text(form, "username");
  const password = form.get("password");
  if (!sender || !host || !verificationRecipient) {
    return { error: t("Sender, SMTP server, and test recipient are required.") };
  }
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    return { error: t("Enter a port from 1 to 65535.") };
  }
  if (!SMTP_SECURITY.some((mode) => mode === security)) {
    return { error: t("Choose how Braino connects to the mail server.") };
  }
  return {
    configuration: { sender, host, port, security, ...(username ? { username } : {}) },
    // A password is used as typed: spaces can belong to it.
    secrets: typeof password === "string" && password ? { password } : {},
    verificationRecipient,
  };
}

async function connectEmail(
  context: NeedContext,
  id: EmailPluginPageId,
  form: FormData,
  t: Translator,
) {
  const settings = emailSettings(id, form, t);
  if ("error" in settings) return settings;
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  if (!encryptionKey || !host) return { error: t("The plugin service is not configured.") };
  const bundled = await bundledPlugin(PLUGIN_MANIFEST_IDS[id]);
  if (!bundled) return { error: t("This provider is not included in this Braino image.") };
  try {
    await withClient((client) =>
      connectWorkspaceEmailPlugin(client, {
        workspaceId: context.setup.workspace.id,
        userId: context.setup.userId,
        manifest: bundled.manifest,
        component: bundled.component,
        ...settings,
        encryptionKey,
        host,
      }),
    );
  } catch {
    return {
      error: t("Braino could not connect this provider. Check the settings and try again."),
    };
  }
  return redirect(`${defaultsPath("email", id)}&saved=1`);
}

export async function action({ request, params }: { request: Request; params: Params }) {
  const t = await requestTranslator(request);
  const context = await needContext(request, params);
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: t(error.message) };
    throw error;
  }
  const { need } = context;
  const intent = text(form, "intent");
  const option = context.options.find((candidate) => candidate.id === text(form, "provider"));
  if (!option) return { error: t("Choose one of the providers listed here.") };
  if (intent === "remove" && option.builtIn) return removeProvider(context, option.builtIn, t);

  if (isModelNeed(need)) {
    if (intent !== "use") return { error: t("Unsupported action.") };
    const manifestId = option.builtIn ? PLUGIN_MANIFEST_IDS[option.builtIn] : option.id;
    if (need === "embedding" && replaced(context, manifestId) && !form.has("rebuild")) {
      return {
        error: t("Confirm that search by meaning will be rebuilt with the new embedding model."),
      };
    }
    return option.builtIn
      ? chooseBuiltInModel(option.builtIn as ModelPluginPageId, need, context, form, t)
      : chooseAddedModel(option, need, context, t);
  }
  if (need === "email" && intent === "connect" && option.builtIn) {
    if (option.builtIn === "resend" && form.has("oauth"))
      return beginOAuth(
        request,
        { workspaceId: context.setup.workspace.id, userId: context.setup.userId },
        form,
        { kind: "email", id: "braino.resend", back: defaultsPath("email", "resend") },
      );
    return connectEmail(context, option.builtIn as EmailPluginPageId, form, t);
  }
  return { error: t("Unsupported action.") };
}

type LoaderData = Awaited<ReturnType<typeof loader>>;
type Selected<Type extends LoaderData["selected"]["type"]> = Extract<
  LoaderData["selected"],
  { type: Type }
>;

function optionName(t: ReturnType<typeof useT>, option: ProviderOption): string {
  return option.builtIn ? builtInPluginCopy(t, option.builtIn).name : (option.name ?? option.id);
}

function StateChip({ state }: { state: OptionState }) {
  const t = useT();
  if (state === "available") return null;
  return (
    <span
      className={cn(
        "neu-well shrink-0 rounded-md px-2 py-1 font-mono text-[11px]",
        state === "in-use" && "text-primary",
        state === "attention" && "text-destructive",
      )}
    >
      {state === "in-use" ? t("In use") : state === "saved" ? t("Saved") : t("Needs attention")}
    </span>
  );
}

function ProviderList({ data }: { data: LoaderData }) {
  const t = useT();
  const chosen = data.selected.type === "none" ? null : data.selected.id;
  return (
    <nav aria-label={t("Providers")} className="space-y-3">
      <ul className="space-y-3">
        {data.options.map((option) => (
          <li key={option.id}>
            <Link
              to={defaultsPath(data.need, option.id)}
              aria-current={option.id === chosen ? "true" : undefined}
              className="neu-surface neu-lift flex items-center gap-3 rounded-lg bg-card p-3 text-foreground aria-[current]:shadow-(--neu-pressed)"
            >
              <CatalogPluginLogo
                brand={option.builtIn ? BUILT_IN_PLUGIN_BRANDS[option.builtIn] : undefined}
                name={optionName(t, option)}
              />
              <span className="min-w-0 flex-1 text-sm font-semibold">{optionName(t, option)}</span>
              <StateChip state={option.state} />
            </Link>
          </li>
        ))}
      </ul>
      {data.need === "chat" ? (
        <a
          href={marketplaceUrl({ workspace: data.origin })}
          className="inline-block font-mono text-xs"
        >
          {t("Add a chat provider from the marketplace")}
        </a>
      ) : null}
    </nav>
  );
}

function SavedNotice({ data, name }: { data: LoaderData; name: string }) {
  const t = useT();
  if (!data.saved) return null;
  return (
    <output className="block rounded-md border border-primary p-3 text-sm">
      {t("{provider} is set up and in use.", { provider: name })}{" "}
      <Link
        to={data.ready ? "/" : "/admin/defaults"}
        className="font-semibold text-primary hover:underline"
      >
        {data.ready ? t("Continue to workspace") : t("Choose the next required provider")}
      </Link>
    </output>
  );
}

/** Changing the embedding model is the one choice that costs something, so it asks first. */
function RebuildConsent() {
  const t = useT();
  return (
    <label className="flex items-start gap-2 text-xs">
      <input type="checkbox" name="rebuild" value="accepted" required className="mt-0.5" />
      <span>
        {t(
          "I understand that search by meaning covers only records embedded with the new model, so it finds less until every record is embedded again.",
        )}
      </span>
    </label>
  );
}

function RemoveProviderForm({ id, label }: { id: PluginPageId; label: string }) {
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="remove" />
      <input type="hidden" name="provider" value={id} />
      <button type="submit" className="neu-button rounded-md px-4 py-2 text-sm text-destructive">
        {label}
      </button>
    </Form>
  );
}

function ModelPanel({ data, selected }: { data: LoaderData; selected: Selected<"model"> }) {
  const t = useT();
  const navigation = useNavigation();
  const saving = navigation.state !== "idle";
  const name = builtInPluginCopy(t, selected.id).name;
  const needsApiKey = selected.setting.requiredSecrets.includes("api_key");
  const storedKey = selected.setting.storedSecrets.includes("api_key");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{name}</CardTitle>
        <CardDescription>
          {needsApiKey
            ? t("This provider keeps its own API key. No other provider can read or reuse it.")
            : t("This provider uses the private Ollama service on this Braino server.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <SavedNotice data={data} name={name} />
        <Form method="post" className="space-y-4">
          <input type="hidden" name="intent" value="use" />
          <input type="hidden" name="provider" value={selected.id} />
          <label className="block text-xs">
            <span className="mb-1 block font-semibold">{t("Model")}</span>
            <input
              name="model"
              defaultValue={selected.setting.model}
              list="provider-models"
              required
              className="w-full rounded-md px-3 py-2 font-mono text-sm"
            />
            <datalist id="provider-models">
              {selected.setting.suggestedModels.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </label>
          {needsApiKey ? (
            <div className="space-y-2">
              <label className="block text-xs">
                <span className="mb-1 block font-semibold">{t("API key")}</span>
                <input
                  name="api_key"
                  type="password"
                  autoComplete="off"
                  required={!storedKey}
                  className="w-full rounded-md px-3 py-2 text-sm"
                />
                <span className="mt-1 block text-muted-foreground">
                  {storedKey
                    ? t("A key is already stored. Leave this empty to keep it.")
                    : t(
                        "This key is encrypted for this provider only and is never displayed again.",
                      )}
                </span>
              </label>
              <CredentialHelp provider={PLUGIN_MANIFEST_IDS[selected.id]} />
            </div>
          ) : null}
          {selected.kind === "embedding" && selected.replaces ? <RebuildConsent /> : null}
          <button
            type="submit"
            disabled={saving}
            className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
          >
            {saving
              ? t("Testing…")
              : selected.active
                ? t("Save changes")
                : t("Use {provider}", { provider: name })}
          </button>
        </Form>
        {selected.installed && !selected.active ? (
          <RemoveProviderForm id={selected.id} label={t("Remove saved settings")} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function AddedPanel({ data, selected }: { data: LoaderData; selected: Selected<"added"> }) {
  const t = useT();
  const navigation = useNavigation();
  const saving = navigation.state !== "idle";
  const settings = `/extensions/installed?${new URLSearchParams({ plugin: selected.id })}`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{selected.name}</CardTitle>
        <CardDescription>
          {t(
            "An extension this workspace added from the marketplace. Its settings are on its page.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <SavedNotice data={data} name={selected.name} />
        {selected.model ? (
          <p className="text-sm">
            <span className="text-muted-foreground">{t("Model")}: </span>
            <span className="font-mono">{selected.model}</span>
          </p>
        ) : null}
        {!selected.verified ? (
          <p role="alert" className="text-sm text-destructive">
            {t("Set up and test this extension in Extensions before using it.")}
          </p>
        ) : null}
        {selected.verified && !selected.active ? (
          <Form method="post" className="space-y-4">
            <input type="hidden" name="intent" value="use" />
            <input type="hidden" name="provider" value={selected.id} />
            {selected.kind === "embedding" && selected.replaces ? <RebuildConsent /> : null}
            <button
              type="submit"
              disabled={saving}
              className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
            >
              {t("Use {provider}", { provider: selected.name })}
            </button>
          </Form>
        ) : null}
        <Link to={settings} className="inline-block text-sm font-semibold hover:underline">
          {t("Open extension settings")}
        </Link>
      </CardContent>
    </Card>
  );
}

function SlackPanel({ data, selected }: { data: LoaderData; selected: Selected<"slack"> }) {
  const t = useT();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {selected.installed
            ? t("Señor Braino is connected")
            : t("Connect {provider}", { provider: "Slack" })}
        </CardTitle>
        <CardDescription>
          {selected.installed
            ? t("Mention Señor Braino in a channel or send it a direct message.")
            : t("Slack will ask which workspace may add Señor Braino, then return here.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SavedNotice data={data} name={"Slack"} />
        {!selected.secure ? (
          <p role="alert" className="text-sm text-destructive">
            {t("Slack requires a public HTTPS address.")}
          </p>
        ) : null}
        {!selected.configured ? (
          <p role="alert" className="text-sm text-destructive">
            {t("The plugin secret key must be configured before connecting Slack.")}
          </p>
        ) : null}
        {selected.installed ? (
          <RemoveProviderForm
            id="slack"
            label={t("Disconnect {provider}", { provider: "Slack" })}
          />
        ) : selected.installUrl ? (
          <a
            href={selected.installUrl}
            className="neu-button inline-flex rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            {t("Connect {provider}", { provider: "Slack" })}
          </a>
        ) : null}
      </CardContent>
    </Card>
  );
}

function EmailPanel({
  data,
  selected,
}: {
  data: LoaderData;
  selected: Selected<"resend" | "smtp">;
}) {
  const t = useT();
  const navigation = useNavigation();
  const saving = navigation.state !== "idle";
  const name = builtInPluginCopy(t, selected.id).name;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {selected.installed
            ? t("{provider} is connected", { provider: name })
            : t("Connect {provider}", { provider: name })}
        </CardTitle>
        <CardDescription>
          {selected.type === "resend"
            ? t("Connect your Resend account and verify it with one test email.")
            : t("Send through your own mail server, and verify it with one test email.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SavedNotice data={data} name={name} />
        {!selected.configured ? (
          <p role="alert" className="text-sm text-destructive">
            {t("The plugin service must be configured before connecting {provider}.", {
              provider: name,
            })}
          </p>
        ) : null}
        {selected.installed ? (
          <div className="space-y-4">
            <p className="text-sm">
              <span className="text-muted-foreground">{t("Sender")}: </span>
              <span className="font-mono">{selected.sender}</span>
            </p>
            {selected.server ? (
              <p className="text-sm">
                <span className="text-muted-foreground">{t("SMTP server")}: </span>
                <span className="font-mono">{selected.server}</span>
              </p>
            ) : null}
            <RemoveProviderForm
              id={selected.id}
              label={t("Disconnect {provider}", { provider: name })}
            />
          </div>
        ) : (
          <Form method="post" className="grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="intent" value="connect" />
            <input type="hidden" name="provider" value={selected.id} />
            <label className="text-xs sm:col-span-2">
              <span className="mb-1 block text-muted-foreground">{t("Sender")}</span>
              <input
                name="sender"
                required
                placeholder={"Braino <hello@example.com>"}
                className="w-full rounded-md px-3 py-2 text-sm"
              />
            </label>
            {selected.type === "resend" ? (
              <OAuthFields id="braino.resend">
                <div className="space-y-2">
                  <label className="block text-xs">
                    <span className="mb-1 block text-muted-foreground">{t("Resend API key")}</span>
                    <input
                      name="api_key"
                      type="password"
                      required
                      autoComplete="off"
                      placeholder={"re_…"}
                      className="w-full rounded-md px-3 py-2 font-mono text-sm"
                    />
                  </label>
                  <CredentialHelp provider={PLUGIN_MANIFEST_IDS[selected.id]} />
                </div>
              </OAuthFields>
            ) : (
              <SmtpFields />
            )}
            <label className="text-xs">
              <span className="mb-1 block text-muted-foreground">{t("Send test to")}</span>
              <input
                name="verification_recipient"
                type="email"
                required
                defaultValue={selected.ownerEmail}
                className="w-full rounded-md px-3 py-2 text-sm"
              />
            </label>
            <div className="sm:col-span-2 sm:text-end">
              <button
                type="submit"
                disabled={saving || !selected.configured}
                className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
              >
                {saving ? t("Testing…") : t("Connect {provider}", { provider: name })}
              </button>
            </div>
          </Form>
        )}
      </CardContent>
    </Card>
  );
}

/** Where the mail server is and how to log in to it; the sender and test recipient are shared. */
function SmtpFields() {
  const t = useT();
  return (
    <>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">{t("SMTP server")}</span>
        <input
          name="host"
          required
          autoComplete="off"
          placeholder={"smtp.example.com"}
          className="w-full rounded-md px-3 py-2 font-mono text-sm"
        />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">{t("Port")}</span>
        <input
          name="port"
          required
          inputMode="numeric"
          pattern="[0-9]{1,5}"
          defaultValue={587}
          className="w-full rounded-md px-3 py-2 font-mono text-sm"
        />
      </label>
      <label className="text-xs sm:col-span-2">
        <span className="mb-1 block text-muted-foreground">{t("Security")}</span>
        <select
          name="security"
          defaultValue="starttls"
          className="w-full rounded-md px-3 py-2 text-sm"
        >
          <option value="starttls">{t("STARTTLS, usually port 587")}</option>
          <option value="tls">{t("TLS, usually port 465")}</option>
          <option value="none">
            {t("None, only for a mail server the operator lists as local")}
          </option>
        </select>
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">{t("Username")}</span>
        <input name="username" autoComplete="off" className="w-full rounded-md px-3 py-2 text-sm" />
      </label>
      <label className="text-xs">
        <span className="mb-1 block text-muted-foreground">{t("Password")}</span>
        <input
          name="password"
          type="password"
          autoComplete="off"
          className="w-full rounded-md px-3 py-2 font-mono text-sm"
        />
      </label>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        {t(
          "Leave the username and password empty for a server that needs no login. With a password and no username, Braino logs in as the sender's address.",
        )}
      </p>
    </>
  );
}

export default function NeedPage() {
  const t = useT();
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData() as { error?: string } | undefined;
  const copy = needCopy(t, data.need);
  const { selected } = data;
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
            {!data.hosted && (
              <>
                <Link to="/admin/defaults">{t("Defaults")}</Link>
                <span aria-hidden>›</span>
              </>
            )}
            <span aria-current="page">{copy.title}</span>
          </nav>
        }
        title={copy.title}
      >
        <p className="text-xs text-muted-foreground">
          {copy.description} {t("Choose the provider this workspace uses for it.")}
        </p>
      </PageHeader>
      {actionData?.error ? (
        <p
          role="alert"
          className="rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {actionData.error}
        </p>
      ) : null}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <ProviderList data={data} />
        {selected.type === "model" ? (
          <ModelPanel key={selected.id} data={data} selected={selected} />
        ) : selected.type === "added" ? (
          <AddedPanel key={selected.id} data={data} selected={selected} />
        ) : selected.type === "slack" ? (
          <SlackPanel data={data} selected={selected} />
        ) : selected.type === "resend" || selected.type === "smtp" ? (
          <EmailPanel key={selected.id} data={data} selected={selected} />
        ) : (
          <p className="neu-well rounded-lg px-5 py-8 text-center text-sm text-muted-foreground">
            {t("This Braino image includes no provider for this.")}
          </p>
        )}
      </div>
    </PageMain>
  );
}
