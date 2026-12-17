import type { CollectionRole } from "@braino/db";
import { withClient } from "@braino/db";
import {
  AccountLinkError,
  WorkspaceAccessError,
  createPasswordResetLink,
  createWorkspaceInvitation,
  getSingleWorkspaceState,
  listWorkspaceCollaborators,
  listWorkspaceInvitations,
  removeWorkspaceCollaborator,
  resetCollaboratorAccount,
  resetCollaboratorSecondFactor,
  resolveWorkspaceEmailPlugin,
  revokeWorkspaceInvitation,
  updateWorkspaceCollaborator,
} from "@braino/host";
import { WRITABLE_TYPES } from "@braino/shared";
import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import { pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

interface LoaderData {
  workspace: { id: string; handle: string };
  currentUserId: string;
  canManage: boolean;
  collaborators: Awaited<ReturnType<typeof listWorkspaceCollaborators>>;
  invitations: Awaited<ReturnType<typeof listWorkspaceInvitations>>;
}

interface ActionData {
  error?: string;
  reset?: { name: string; email: string };
}

const ROLE_LABELS: Record<CollectionRole, string> = {
  owner: msg("Owner"),
  writer: msg("Writer"),
  reader: msg("Reader"),
};

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Collaborators · Braino") }];
}

export async function loader({ request }: { request: Request }): Promise<LoaderData | Response> {
  const user = await getCurrentUser(request);
  if (!user) return redirect("/");
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) return redirect("/");
  return withClient(async (client) => {
    const membership = await client.query<{ role: string }>(
      "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
      [state.workspace.id, user.id],
    );
    if (!membership.rows[0]) return redirect("/");
    return {
      workspace: state.workspace,
      currentUserId: user.id,
      canManage: membership.rows[0].role === "owner",
      collaborators: await listWorkspaceCollaborators(client, state.workspace.id),
      invitations:
        membership.rows[0].role === "owner"
          ? await listWorkspaceInvitations(client, state.workspace.id)
          : [],
    };
  });
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function role(form: FormData): CollectionRole {
  return text(form, "role") as CollectionRole;
}

function writeTypes(form: FormData): string[] {
  return form.getAll("write_types").filter((value): value is string => typeof value === "string");
}

export async function action({ request }: { request: Request }): Promise<Response | ActionData> {
  const t = await requestTranslator(request);
  const user = await getCurrentUser(request);
  if (!user)
    return Response.json({ error: t("Sign in to manage collaborators.") }, { status: 401 });
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized)
    return Response.json({ error: t("Finish setup first.") }, { status: 409 });
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return { error: t(error.message) };
    throw error;
  }
  const intent = text(form, "intent");
  try {
    if (intent === "invite") {
      const encryptionKey = pluginSecretsKey();
      const host = pluginHostConnection();
      if (!encryptionKey || !host) {
        return { error: t("Configure the plugin service before inviting collaborators.") };
      }
      await withClient(async (client) => {
        const provider = await resolveWorkspaceEmailPlugin(client, {
          workspaceId: state.workspace.id,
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
          workspaceId: state.workspace.id,
          actorId: user.id,
          email: text(form, "email"),
          role: role(form),
          writeTypes: writeTypes(form),
        });
        const joinUrl = `${publicOrigin(request)}/join/${encodeURIComponent(invitation.token)}`;
        try {
          await provider.send({
            to: [invitation.email],
            subject: `You're invited to ${state.workspace.name} on Braino`,
            text: [
              `${user.name} invited you to collaborate in ${state.workspace.name} on Braino.`,
              "",
              `Accept invitation: ${joinUrl}`,
              "",
              "This link works once and expires in 48 hours.",
            ].join("\n"),
          });
        } catch (error) {
          await revokeWorkspaceInvitation(client, {
            workspaceId: state.workspace.id,
            actorId: user.id,
            invitationId: invitation.id,
          });
          throw error;
        }
      });
      return redirect("/collaborators?invited=1");
    }
    if (intent === "revoke_invitation") {
      await withClient((client) =>
        revokeWorkspaceInvitation(client, {
          workspaceId: state.workspace.id,
          actorId: user.id,
          invitationId: text(form, "invitation_id"),
        }),
      );
    } else if (intent === "update") {
      await withClient((client) =>
        updateWorkspaceCollaborator(client, {
          workspaceId: state.workspace.id,
          actorId: user.id,
          userId: text(form, "user_id"),
          role: role(form),
          writeTypes: writeTypes(form),
        }),
      );
    } else if (intent === "remove") {
      await withClient((client) =>
        removeWorkspaceCollaborator(client, {
          workspaceId: state.workspace.id,
          actorId: user.id,
          userId: text(form, "user_id"),
        }),
      );
    } else if (intent === "reset_account") {
      // An owner's account reset, ported from Hosted Braino's superadmin reset
      // (lib/account-reset.server.ts): the collaborator moves to an address the
      // owner checked, loses every sign-in credential, and gets the link that
      // chooses a new password there. Checked first that the link can be sent.
      const encryptionKey = pluginSecretsKey();
      const host = pluginHostConnection();
      if (!encryptionKey || !host) {
        return { error: t("Connect an email provider before resetting an account.") };
      }
      return await withClient(async (client): Promise<ActionData> => {
        const provider = await resolveWorkspaceEmailPlugin(client, {
          workspaceId: state.workspace.id,
          encryptionKey,
          host,
        });
        if (!provider)
          return { error: t("Connect an email provider before resetting an account.") };
        const reset = await resetCollaboratorAccount(client, {
          workspaceId: state.workspace.id,
          actorId: user.id,
          userId: text(form, "user_id"),
          email: text(form, "email"),
        });
        const failed = (problem: string) => ({
          error: t("The account was reset, but the setup email wasn't sent: {problem}", {
            problem,
          }),
        });
        const link = await createPasswordResetLink(client, { email: reset.email });
        if (!link) return failed(t("Try again in a minute."));
        const resetUrl = `${publicOrigin(request)}/reset-password/${encodeURIComponent(link.token)}`;
        try {
          await provider.send({
            to: [link.email],
            subject: `Set up your ${link.workspaceName} account again`,
            text: [
              `${user.name} reset your ${link.workspaceName} account on Braino, so you can sign in again.`,
              "",
              `Choose a new password: ${resetUrl}`,
              "",
              "Then set up a passkey or an authenticator app the first time you sign in. This link works once and expires in one hour.",
            ].join("\n"),
          });
        } catch (error) {
          return failed(error instanceof Error ? error.message : t("Unknown email error."));
        }
        return { reset: { name: reset.name, email: reset.email } };
      });
    } else if (intent === "reset_second_factor") {
      await withClient((client) =>
        resetCollaboratorSecondFactor(client, {
          workspaceId: state.workspace.id,
          actorId: user.id,
          userId: text(form, "user_id"),
        }),
      );
    } else {
      return { error: t("Unknown collaborator action.") };
    }
    return redirect("/collaborators");
  } catch (error) {
    if (error instanceof WorkspaceAccessError || error instanceof AccountLinkError) {
      return Response.json({ error: t(error.message) }, { status: error.status });
    }
    const pgError = error as { code?: string; constraint?: string };
    if (pgError.code === "23505") {
      return Response.json(
        { error: t("That email or username is already in use.") },
        { status: 409 },
      );
    }
    return { error: t(error instanceof Error ? error.message : "Could not invite collaborator.") };
  }
}

function Breadcrumb({ handle }: { handle: string }) {
  const t = useT();
  return (
    <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
      <Link to="/" className="hover:underline">
        {"Braino"}
      </Link>
      <span aria-hidden>›</span>
      <Link to="/" className="hover:underline">
        {handle}
      </Link>
      <span aria-hidden>›</span>
      <Link to="/admin" className="hover:underline">
        {t("Admin")}
      </Link>
      <span aria-hidden>›</span>
      <span>{t("Collaborators")}</span>
    </nav>
  );
}

function WriteTypeSelect({ selected }: { selected?: string[] }) {
  const t = useT();
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{t("Per-type writes for readers")}</span>
      <select
        name="write_types"
        multiple
        defaultValue={selected?.includes("*") ? [] : selected}
        className="min-h-28 w-full rounded-md px-3 py-2 text-sm"
      >
        {WRITABLE_TYPES.map((type) => (
          <option value={type} key={type}>
            {type}
          </option>
        ))}
      </select>
    </label>
  );
}

function RoleSelect({ value }: { value?: CollectionRole }) {
  const t = useT();
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{t("Role")}</span>
      <select
        name="role"
        defaultValue={value ?? "writer"}
        className="w-full rounded-md px-3 py-2 text-sm"
      >
        <option value="owner">{t(ROLE_LABELS.owner)}</option>
        <option value="writer">{t(ROLE_LABELS.writer)}</option>
        <option value="reader">{t(ROLE_LABELS.reader)}</option>
      </select>
    </label>
  );
}

function Field({
  label,
  ...input
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <input
        {...input}
        className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}

export default function Collaborators() {
  const t = useT();
  const data = useLoaderData() as LoaderData;
  const actionData = useActionData() as ActionData | undefined;
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        breadcrumb={<Breadcrumb handle={data.workspace.handle} />}
        title={t("Collaborators")}
      >
        <p className="text-xs text-muted-foreground">
          {t("People who can sign in to this workspace and the records they may author.")}
        </p>
      </PageHeader>

      {actionData?.error ? (
        <p role="alert" className="text-sm text-destructive">
          {actionData.error}
        </p>
      ) : null}
      {actionData?.reset ? (
        <output className="block text-sm">
          {t("Reset {name}'s account and sent a setup link to {email}.", actionData.reset)}
        </output>
      ) : null}

      <section className="space-y-3">
        {data.collaborators.map((person) => {
          const self = person.id === data.currentUserId;
          return (
            <Card key={person.id}>
              <CardContent className="pt-4">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <h2 className="text-sm font-semibold">{person.name}</h2>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    @{person.username} · {person.email}
                  </span>
                  <span className="ms-auto text-xs capitalize text-muted-foreground">
                    {t(ROLE_LABELS[person.role])}
                  </span>
                </div>
                {data.canManage && !self ? (
                  <Form method="post" className="mt-4 grid gap-3 sm:grid-cols-2">
                    <input type="hidden" name="user_id" value={person.id} />
                    <RoleSelect value={person.role} />
                    <WriteTypeSelect selected={person.write_types} />
                    <div className="flex items-end gap-2 sm:col-span-2 sm:justify-end">
                      <button
                        type="submit"
                        name="intent"
                        value="reset_second_factor"
                        title={t(
                          "For someone who lost their passkeys and authenticator app: they set up a new one the next time they sign in with their password.",
                        )}
                        className="neu-button rounded-md px-3 py-2 text-xs font-semibold"
                      >
                        {t("Reset second factor")}
                      </button>
                      <button
                        type="submit"
                        name="intent"
                        value="remove"
                        className="neu-button rounded-md px-3 py-2 text-xs font-semibold text-destructive"
                      >
                        {t("Remove access")}
                      </button>
                      <button
                        type="submit"
                        name="intent"
                        value="update"
                        className="neu-button rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground"
                      >
                        {t("Save access")}
                      </button>
                    </div>
                  </Form>
                ) : null}
                {data.canManage && !self ? (
                  <details className="mt-3 text-xs">
                    <summary className="cursor-pointer text-muted-foreground">
                      {t("Account reset")}
                    </summary>
                    <Form method="post" className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]">
                      <input type="hidden" name="intent" value="reset_account" />
                      <input type="hidden" name="user_id" value={person.id} />
                      <p className="text-muted-foreground sm:col-span-2">
                        {t(
                          "For someone who lost their password and second factor, or the address they sign in with: Braino moves the account to an address you checked with them, removes their password, passkeys and authenticator app, signs them out everywhere and emails a link to choose a new password.",
                        )}
                      </p>
                      <Field
                        label={t("Verified email")}
                        name="email"
                        type="email"
                        required
                        defaultValue={person.email}
                      />
                      <div className="flex items-end">
                        <button
                          type="submit"
                          className="neu-button rounded-md px-3 py-2 text-xs font-semibold text-destructive"
                        >
                          {t("Reset account and send setup link")}
                        </button>
                      </div>
                    </Form>
                  </details>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </section>

      {data.canManage && data.invitations.length ? (
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold">{t("Pending invitations")}</h2>
            <p className="text-xs text-muted-foreground">
              {t("Invitation links expire after 48 hours and can be used once.")}
            </p>
          </div>
          {data.invitations.map((invitation) => (
            <Card key={invitation.id}>
              <CardContent className="flex flex-wrap items-center gap-3 pt-4">
                <div>
                  <p className="text-sm font-semibold">{invitation.email}</p>
                  <p className="text-xs capitalize text-muted-foreground">
                    {t(ROLE_LABELS[invitation.role])}
                  </p>
                </div>
                <Form method="post" className="ms-auto">
                  <input type="hidden" name="intent" value="revoke_invitation" />
                  <input type="hidden" name="invitation_id" value={invitation.id} />
                  <button
                    type="submit"
                    className="neu-button rounded-md px-3 py-2 text-xs font-semibold text-destructive"
                  >
                    {t("Revoke invitation")}
                  </button>
                </Form>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}

      {data.canManage ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("Invite collaborator")}</CardTitle>
            <CardDescription>
              {t("Email a secure link so they can create their own Braino account.")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Form method="post" className="grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="intent" value="invite" />
              <div className="sm:col-span-2">
                <Field label={t("Email")} name="email" type="email" required />
              </div>
              <RoleSelect />
              <WriteTypeSelect />
              <div className="sm:col-span-2 sm:text-end">
                <button
                  type="submit"
                  className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                >
                  {t("Send invitation")}
                </button>
              </div>
            </Form>
          </CardContent>
        </Card>
      ) : null}
    </PageMain>
  );
}
