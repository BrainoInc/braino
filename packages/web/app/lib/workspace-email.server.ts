import { withClient } from "@braino/db";
import { getSingleWorkspaceState, resolveWorkspaceEmailPlugin } from "@braino/host";
import { msg } from "@braino/shared/i18n";
import { pluginHostConnection, pluginSecretsKey } from "./model-setup.server";

// Sending one email through the workspace's email plugin, as forgot-password
// and invitations do, for the account emails ported from Hosted Braino (a
// change-email link, an owner's account reset). Hosted Braino always has its
// own email service; an open instance sends email only once its owner connects
// an email plugin, so each says why it can't when there is none.

export const NO_EMAIL = msg("Connect an email provider first: Braino can't send email yet.");

export interface Email {
  to: string;
  subject: string;
  text: string;
}

export type EmailResult = { sent: true } | { sent: false; error: string };

/** Send `email` with the workspace's email plugin, or say why it can't be. */
export async function sendWorkspaceEmail(email: Email): Promise<EmailResult> {
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  if (!encryptionKey || !host) return { sent: false, error: NO_EMAIL };
  try {
    return await withClient(async (client) => {
      const state = await getSingleWorkspaceState(client);
      if (!state.initialized) return { sent: false, error: NO_EMAIL };
      const provider = await resolveWorkspaceEmailPlugin(client, {
        workspaceId: state.workspace.id,
        encryptionKey,
        host,
      });
      if (!provider) return { sent: false, error: NO_EMAIL };
      await provider.send({ to: [email.to], subject: email.subject, text: email.text });
      return { sent: true };
    });
  } catch (error) {
    console.error("Could not send email", error);
    return { sent: false, error: msg("The email provider didn't send it. Try again later.") };
  }
}

/** Whether the workspace can send email now: an email plugin is connected. */
export async function canSendEmail(): Promise<boolean> {
  const encryptionKey = pluginSecretsKey();
  const host = pluginHostConnection();
  if (!encryptionKey || !host) return false;
  return withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    if (!state.initialized) return false;
    return Boolean(
      await resolveWorkspaceEmailPlugin(client, {
        workspaceId: state.workspace.id,
        encryptionKey,
        host,
      }).catch(() => null),
    );
  });
}
