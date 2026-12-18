import { type CollectionRole, withClient } from "@braino/db";
import {
  AccountLinkError,
  createWorkspaceInvitation,
  resolveWorkspaceEmailPlugin,
  revokeWorkspaceInvitation,
} from "@braino/host";
import { requestTranslator } from "~/locales/catalog";
import { pluginHostConnection, pluginSecretsKey } from "./model-setup.server";
import { publicOrigin } from "./public-origin.server";

export async function sendInvitation(
  request: Request,
  user: { id: string; name: string },
  workspace: { id: string; name: string },
  form: FormData,
) {
  const t = await requestTranslator(request);
  const email = String(form.get("email") ?? "").trim();
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  if (!encryptionKey || !host) {
    return { error: t("Configure the plugin service before inviting collaborators.") };
  }
  await withClient(async (client) => {
    const provider = await resolveWorkspaceEmailPlugin(client, {
      workspaceId: workspace.id,
      encryptionKey,
      host,
    });
    if (!provider) {
      throw new AccountLinkError(
        "Connect an email provider before inviting collaborators.",
        "email_provider_required",
        409,
      );
    }
    const invitation = await createWorkspaceInvitation(client, {
      workspaceId: workspace.id,
      actorId: user.id,
      email,
      role: String(form.get("role")) as CollectionRole,
      writeTypes: form.getAll("write_types").map(String),
    });
    const joinUrl = `${publicOrigin(request)}/join/${encodeURIComponent(invitation.token)}`;
    try {
      await provider.send({
        to: [invitation.email],
        subject: `You're invited to ${workspace.name} on Braino`,
        text: [
          `${user.name} invited you to collaborate in ${workspace.name} on Braino.`,
          "",
          `Accept invitation: ${joinUrl}`,
          "",
          "This link works once and expires in 48 hours.",
        ].join("\n"),
      });
    } catch (error) {
      await revokeWorkspaceInvitation(client, {
        workspaceId: workspace.id,
        actorId: user.id,
        invitationId: invitation.id,
      });
      throw error;
    }
  });

  return { invited: email };
}
