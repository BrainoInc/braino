import { withClient } from "@braino/db";
import {
  PluginInstallationError,
  WHATSAPP_PLUGIN_ID,
  WhatsAppConnectionError,
  type WhatsAppState,
  cancelWhatsAppPairing,
  createTeamChatLinkCode,
  disconnectWhatsApp,
  getSingleWorkspaceState,
  getWhatsAppState,
  getWorkspaceRole,
  listTeamChatIdentities,
  refreshWhatsAppPairing,
  removeTeamChatIdentities,
  startWhatsAppPairing,
} from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { useEffect } from "react";
import { Form, Link, redirect, useActionData, useLoaderData, useRevalidator } from "react-router";
import { bundledPlugin } from "~/lib/bundled-model-plugins.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { pluginSecretsKey } from "~/lib/model-setup.server";
import { brainoPluginGatewayUrl } from "~/lib/plugin-gateway-state.server";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

// Señor Braino in WhatsApp (product decision_01MAM59AC31H251VTREQ00GWB8).
// Owners tie a WhatsApp group to this Braino here; every member ties their own
// WhatsApp account to themselves here, because WhatsApp gives Braino no email
// to know them by (security decision_01MAM59YEV5YZT0KPK8PW5G0GN).

interface ActionData {
  personalCode?: string;
  error?: string;
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("WhatsApp · Braino") }];
}

export async function loader({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  if (!user) throw redirect("/");
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw redirect("/");
  const encryptionKey = pluginSecretsKey();
  const workspaceId = state.workspace.id;
  return withClient(async (client) => {
    let whatsapp: WhatsAppState = await getWhatsAppState(client, { workspaceId });
    if (whatsapp.status === "pending" && encryptionKey) {
      // Has the code been posted in a group since this page was last shown?
      const bundled = await bundledPlugin(WHATSAPP_PLUGIN_ID);
      if (bundled) {
        whatsapp = await refreshWhatsAppPairing(client, {
          workspaceId,
          gatewayUrl: brainoPluginGatewayUrl(),
          encryptionKey,
          manifest: bundled.manifest,
          component: bundled.component,
        }).catch(() => whatsapp);
      }
    }
    const identities = await listTeamChatIdentities(client, {
      workspaceId,
      userId: user.id,
      provider: WHATSAPP_PLUGIN_ID,
    });
    return {
      workspace: state.workspace,
      owner: (await getWorkspaceRole(client, workspaceId, user.id)) === "owner",
      whatsapp,
      linked: identities.length > 0,
      secure: publicOrigin(request).startsWith("https://"),
      configured: Boolean(encryptionKey),
    };
  });
}

function text(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export async function action({ request }: { request: Request }): Promise<ActionData | Response> {
  const t = await requestTranslator(request);
  const user = await getCurrentUser(request);
  if (!user) return Response.json({ error: t("Sign in first.") }, { status: 401 });
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized)
    return Response.json({ error: t("Finish setup first.") }, { status: 409 });
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (caught) {
    if (caught instanceof RequestBodyError) {
      return Response.json({ error: t(caught.message) }, { status: caught.status });
    }
    throw caught;
  }
  const intent = text(form, "intent");
  const workspaceId = state.workspace.id;
  const identity = { workspaceId, userId: user.id, provider: WHATSAPP_PLUGIN_ID };
  if (intent === "code") {
    const created = await withClient((client) => createTeamChatLinkCode(client, identity));
    return { personalCode: created.code };
  }
  if (intent === "forget") {
    await withClient((client) => removeTeamChatIdentities(client, identity));
    return redirect("/whatsapp");
  }
  const encryptionKey = pluginSecretsKey();
  if (!encryptionKey) {
    return Response.json(
      { error: t("The plugin secret key must be configured before connecting WhatsApp.") },
      { status: 503 },
    );
  }
  try {
    if (intent === "connect") {
      await withClient((client) =>
        startWhatsAppPairing(client, {
          workspaceId,
          userId: user.id,
          instanceUrl: publicOrigin(request),
          gatewayUrl: brainoPluginGatewayUrl(),
          encryptionKey,
        }),
      );
      return redirect("/whatsapp");
    }
    if (intent === "cancel") {
      await withClient((client) => cancelWhatsAppPairing(client, { workspaceId, userId: user.id }));
      return redirect("/whatsapp");
    }
    if (intent === "disconnect") {
      await withClient((client) =>
        disconnectWhatsApp(client, { workspaceId, userId: user.id, encryptionKey }),
      );
      return redirect("/whatsapp");
    }
  } catch (caught) {
    if (caught instanceof PluginInstallationError) {
      return Response.json(
        { error: t("Only a workspace owner can connect or disconnect WhatsApp.") },
        { status: caught.status },
      );
    }
    if (caught instanceof WhatsAppConnectionError) {
      const message =
        caught.code === "address_not_public"
          ? t("WhatsApp needs this Braino to have a public HTTPS address.")
          : caught.code === "whatsapp_offline"
            ? t("Braino's WhatsApp number is offline right now. Try again later.")
            : caught.code === "not_connected"
              ? t("WhatsApp is not connected.")
              : t("Braino's WhatsApp service could not be reached. Try again in a minute.");
      return Response.json({ error: message }, { status: 502 });
    }
    throw caught;
  }
  return Response.json({ error: t("Unknown WhatsApp action.") }, { status: 400 });
}

const buttonClass =
  "rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted";

export default function WhatsAppPage() {
  const t = useT();
  const data = useLoaderData() as Awaited<ReturnType<typeof loader>>;
  const actionData = useActionData() as ActionData | undefined;
  const revalidator = useRevalidator();
  const pending = data.whatsapp.status === "pending";
  // While a code waits to be posted, look every few seconds for the group.
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => revalidator.revalidate(), 5_000);
    return () => clearInterval(timer);
  }, [pending, revalidator]);

  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={
          <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <Link to="/" className="hover:underline">
              {"Braino"}
            </Link>
            <span aria-hidden>›</span>
            <span>{data.workspace.handle}</span>
            <span aria-hidden>›</span>
            <span>{"WhatsApp"}</span>
          </nav>
        }
        title={t("Señor Braino in WhatsApp")}
      >
        <p className="text-xs text-muted-foreground">
          {t(
            "Add Braino's WhatsApp number to a group, and Señor Braino answers there when someone tags him or replies to him.",
          )}
        </p>
      </PageHeader>

      {actionData?.error ? (
        <p role="alert" className="text-sm text-destructive">
          {actionData.error}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("Your WhatsApp")}</CardTitle>
          <CardDescription>
            {data.linked
              ? t("Señor Braino knows your WhatsApp account and answers you with your own access.")
              : t(
                  "WhatsApp does not tell Braino who you are, so Señor Braino only answers people who show him once. Get a code here and send it to him from your own WhatsApp.",
                )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {actionData?.personalCode ? (
            <div className="space-y-2">
              <p className="text-sm">
                {t("In the group, tag Señor Braino and write this. It works once, for 15 minutes.")}
              </p>
              <input
                readOnly
                value={`link ${actionData.personalCode}`}
                aria-label={t("Your personal code")}
                onFocus={(event) => event.currentTarget.select()}
                className="w-full rounded-md px-3 py-2 font-mono text-sm"
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Form method="post">
              <input type="hidden" name="intent" value="code" />
              <button type="submit" className={buttonClass}>
                {data.linked ? t("Link another WhatsApp account") : t("Get my code")}
              </button>
            </Form>
            {data.linked ? (
              <Form method="post">
                <input type="hidden" name="intent" value="forget" />
                <button type="submit" className={buttonClass}>
                  {t("Forget my WhatsApp")}
                </button>
              </Form>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {data.owner ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {data.whatsapp.status === "connected"
                ? t("Connected to {group}", { group: data.whatsapp.groupName })
                : t("Connect a WhatsApp group")}
            </CardTitle>
            <CardDescription>
              {t(
                "Braino's number is a member of the group, so Braino's WhatsApp service receives every message in it. It passes on to this Braino only messages that tag Señor Braino or reply to him, and keeps none of them. His answers are posted in the group, where every member reads them.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {data.whatsapp.status === "connected" ? (
              <Form method="post">
                <input type="hidden" name="intent" value="disconnect" />
                <button type="submit" className={buttonClass}>
                  {t("Disconnect {provider}", { provider: "WhatsApp" })}
                </button>
              </Form>
            ) : data.whatsapp.status === "pending" ? (
              <>
                <ol className="list-decimal space-y-2 ps-5 text-sm">
                  <li>
                    {t("Add this number to your WhatsApp group: {number}", {
                      number: `+${data.whatsapp.number}`,
                    })}
                  </li>
                  <li>{t("Post this code in the group. It works once, for 30 minutes.")}</li>
                </ol>
                <input
                  readOnly
                  value={data.whatsapp.code}
                  aria-label={t("Code for the group")}
                  onFocus={(event) => event.currentTarget.select()}
                  className="w-full rounded-md px-3 py-2 font-mono text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  {t("This page notices by itself when the code has been posted.")}
                </p>
                <Form method="post">
                  <input type="hidden" name="intent" value="cancel" />
                  <button type="submit" className={buttonClass}>
                    {t("Cancel")}
                  </button>
                </Form>
              </>
            ) : !data.secure ? (
              <p className="text-sm text-muted-foreground">
                {t("WhatsApp needs this Braino to have a public HTTPS address.")}
              </p>
            ) : !data.configured ? (
              <p className="text-sm text-muted-foreground">
                {t("The plugin secret key must be configured before connecting WhatsApp.")}
              </p>
            ) : (
              <Form method="post">
                <input type="hidden" name="intent" value="connect" />
                <button type="submit" className={buttonClass}>
                  {t("Connect {provider}", { provider: "WhatsApp" })}
                </button>
              </Form>
            )}
          </CardContent>
        </Card>
      ) : data.whatsapp.status !== "connected" ? (
        <p className="text-sm text-muted-foreground">
          {t("No WhatsApp group is connected yet. A workspace owner can connect one on this page.")}
        </p>
      ) : null}
    </PageMain>
  );
}
