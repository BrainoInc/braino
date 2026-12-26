import { connectorPlugin } from "@braino/connector-plugins";
import { withClient } from "@braino/db";
import {
  connectConnector,
  connectWorkspaceEmailPlugin,
  getSingleWorkspaceState,
  getWorkspaceRole,
  syncConnectorConnection,
} from "@braino/host";
import {
  connectCollectionApp,
  marketplaceAction,
  providersManaged,
} from "@braino/host/marketplace";
import { revokeGrant } from "@braino/shared/integration-secret";
import { bundledPlugin } from "~/lib/bundled-model-plugins.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { pendingOAuth, redeem, returnToSetup } from "~/lib/integration-oauth.server";
import { pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";

export async function loader({ request }: { request: Request }) {
  const user = await getCurrentUser(request);
  const state = await withClient(getSingleWorkspaceState);
  const encryptionKey = pluginSecretsKey();
  if (
    !encryptionKey ||
    !user?.hasName ||
    !user.hasSecondFactor ||
    !state.initialized ||
    (await withClient((client) => getWorkspaceRole(client, state.workspace.id, user.id))) !==
      "owner"
  )
    throw new Response("Owner access required", { status: 403 });
  const owner = { userId: user.id, workspaceId: state.workspace.id };
  const pending = pendingOAuth(request, owner, encryptionKey);
  const { target, provider, config } = pending;
  const q = new URL(request.url).searchParams;
  const code = q.get("code");
  if (q.has("error") || !code) return returnToSetup(pending, true);
  let unclaimed: string | undefined;
  try {
    const grant = await redeem(pending, code);
    unclaimed = grant;
    if (target.kind === "native") {
      const { adapter } = connectorPlugin(provider);
      const connection = await connectConnector(withClient, {
        ...owner,
        ...(target.collectionId ? { collectionId: target.collectionId } : {}),
        adapter,
        credential: grant,
        encryptionKey,
      });
      unclaimed = undefined;
      await syncConnectorConnection(withClient, {
        connectionId: connection.id,
        userId: user.id,
        encryptionKey,
        adapter,
      });
    } else {
      const host = pluginHostConnection();
      if (!host) throw Error("Missing plugin service");
      const runtime = { host, encryptionKey };
      const secrets: Record<string, string> =
        provider === "jira" || provider === "confluence"
          ? { api_token: grant, email: "oauth" }
          : provider === "notion" || provider === "github_source"
            ? { token: grant }
            : { api_key: grant };
      if (target.kind === "collection") {
        await connectCollectionApp(
          withClient,
          owner,
          {
            collectionId: target.collectionId,
            expectedPluginId: target.id,
            configuration: config,
            secrets,
            // A first sync that fails leaves a saved connection to retry, so
            // its grant must outlive the failure.
            onStored: () => {
              unclaimed = undefined;
            },
          },
          runtime,
        );
      } else if (target.kind === "extension") {
        const form = new FormData();
        form.set("pluginId", target.id);
        form.set("installationId", target.installationId);
        form.set("intent", "configure");
        for (const [name, value] of Object.entries(config)) form.set(`config:${name}`, value);
        for (const [name, value] of Object.entries(secrets)) form.set(`secret:${name}`, value);
        await marketplaceAction(withClient, owner, form, runtime);
      } else {
        if (
          providersManaged() ||
          provider !== "resend" ||
          !config.sender ||
          !config.verification_recipient
        )
          throw Error("Email unavailable");
        const bundled = await bundledPlugin("braino.resend");
        if (!bundled) throw Error("Missing email provider");
        await withClient((client) =>
          connectWorkspaceEmailPlugin(client, {
            ...owner,
            ...runtime,
            manifest: bundled.manifest,
            component: bundled.component,
            configuration: { sender: config.sender },
            verificationRecipient: config.verification_recipient,
            secrets,
          }),
        );
      }
    }
    return returnToSetup(pending);
  } catch {
    if (unclaimed) await revokeGrant(unclaimed).catch(() => undefined);
    return returnToSetup(pending, true);
  }
}
