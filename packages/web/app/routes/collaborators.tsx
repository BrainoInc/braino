import type { CollectionRole } from "@braino/db";
import { withClient } from "@braino/db";
import {
  AccountLinkError,
  EmailEndingError,
  WorkspaceAccessError,
  createPasswordResetLink,
  getSingleWorkspaceState,
  listWorkspaceCollaborators,
  listWorkspaceInvitations,
  removeWorkspaceCollaborator,
  requireWorkspaceOwner,
  resetCollaboratorAccount,
  resetCollaboratorSecondFactor,
  resolveWorkspaceEmailPlugin,
  revokeWorkspaceInvitation,
  saveCentralSignInRegistration,
  setCentralSignInEmailEndings,
  setCentralSignInEnabled,
  updateWorkspaceCollaborator,
} from "@braino/host";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { PageMain } from "@braino/ui";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import {
  Field,
  InvitationFields,
  ROLE_LABELS,
  RoleSelect,
  WriteTypeSelect,
} from "~/components/invitation-fields";
import {
  CentralSignInFailure,
  centralSignIn,
  registerWithCentralService,
} from "~/lib/central-sign-in.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { sendInvitation } from "~/lib/invitation.server";
import { pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { encryptSecret } from "~/lib/secret-box.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

interface LoaderData {
  workspace: { id: string; handle: string };
  currentUserId: string;
  canManage: boolean;
  collaborators: Awaited<ReturnType<typeof listWorkspaceCollaborators>>;
  invitations: Awaited<ReturnType<typeof listWorkspaceInvitations>>;
  /** "Log in with Braino", for the owner: whether people are offered it, whether
   *  this instance has what it needs to (`ready`), and the email endings that
   *  let people in uninvited. Null for everyone else. */
  central: { on: boolean; ready: boolean; emailEndings: string[] } | null;
}

interface ActionData {
  error?: string;
  reset?: { name: string; email: string };
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Collaborators · Braino") }];
}

export async function loader({ request }: { request: Request }): Promise<LoaderData | Response> {
  const user = await getCurrentUser(request);
  if (!user) return redirect("/");
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) return redirect("/");
  const central = await centralSignIn();
  return withClient(async (client) => {
    const membership = await client.query<{ role: string }>(
      "SELECT role FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
      [state.workspace.id, user.id],
    );
    if (!membership.rows[0]) return redirect("/");
    return {
      central:
        membership.rows[0].role === "owner"
          ? {
              on: central.offered,
              ready: Boolean(central.client),
              emailEndings: central.emailEndings,
            }
          : null,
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
      const result = await sendInvitation(request, user, state.workspace, form);
      if ("error" in result) return result;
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
    } else if (intent === "central_on" || intent === "central_off") {
      // "Log in with Braino" (decision_01MACH9393GCHD1CE7MZ29QTPZ): the
      // owner's switch. Turning it on where this instance has nothing to sign
      // in with yet registers it with the accounts service first
      // (decision_01MACFWQPEGE2WBZ2F7KHJ6DGP).
      await withClient((client) => requireWorkspaceOwner(client, state.workspace.id, user.id));
      if (intent === "central_on" && !(await centralSignIn()).client) {
        try {
          const made = await registerWithCentralService(request, state.workspace.name);
          await withClient((client) =>
            saveCentralSignInRegistration(client, state.workspace.id, {
              issuer: made.issuer,
              clientId: made.clientId,
              sealedClientSecret: encryptSecret(made.clientSecret),
            }),
          );
        } catch (error) {
          if (!(error instanceof CentralSignInFailure)) throw error;
          console.warn(`[log-in-with-braino] ${error.message}`);
          return {
            error: t(
              "This Braino couldn't register with Braino's accounts service. It needs a public https address, and the service must be reachable from here.",
            ),
          };
        }
      } else {
        await withClient((client) =>
          setCentralSignInEnabled(client, state.workspace.id, intent === "central_on"),
        );
      }
    } else if (intent === "central_endings") {
      await withClient((client) => requireWorkspaceOwner(client, state.workspace.id, user.id));
      try {
        await withClient((client) =>
          setCentralSignInEmailEndings(
            client,
            state.workspace.id,
            text(form, "email_endings").split(/[\s,]+/),
          ),
        );
      } catch (error) {
        if (!(error instanceof EmailEndingError)) throw error;
        return {
          error:
            error.reason === "public"
              ? t(
                  "Anyone can get an address at {ending}, so it can't be listed. Invite those people one by one.",
                  { ending: error.ending },
                )
              : t("{ending} isn't an email ending. Type a domain, like example.com.", {
                  ending: error.ending,
                }),
        };
      }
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

/** The owner's settings for "Log in with Braino": the switch, and the email
 *  endings that stand as an invitation (decision_01MAC39H8MNKA2ACWAPHSXEGJE). */
function LogInWithBraino({ central }: { central: NonNullable<LoaderData["central"]> }) {
  const t = useT();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Log in with Braino")}</CardTitle>
        <CardDescription>
          {central.on
            ? t(
                "People you invite can sign in with their Braino account instead of a password for this Braino. You still decide who gets in.",
              )
            : t(
                "Let people you invite sign in with their Braino account instead of a password for this Braino. You still decide who gets in.",
              )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Form method="post">
          <button
            type="submit"
            name="intent"
            value={central.on ? "central_off" : "central_on"}
            className="neu-button rounded-md px-3 py-2 text-xs font-semibold"
          >
            {central.on ? t("Turn off Log in with Braino") : t("Turn on Log in with Braino")}
          </button>
          {central.on || central.ready ? null : (
            <p className="mt-2 text-xs text-muted-foreground">
              {t(
                "Turning it on tells Braino's accounts service this Braino's name and address. Each person is shown both before their first sign-in here.",
              )}
            </p>
          )}
        </Form>
        {central.on ? (
          <Form method="post" className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <input type="hidden" name="intent" value="central_endings" />
            <Field
              label={t("Email endings that join without an invitation")}
              name="email_endings"
              defaultValue={central.emailEndings.join(", ")}
              placeholder={"example.com"}
            />
            <div className="flex items-end">
              <button
                type="submit"
                className="neu-button rounded-md px-3 py-2 text-xs font-semibold"
              >
                {t("Save email endings")}
              </button>
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              {t(
                "Anyone whose Braino account has a confirmed email at one of these joins as a reader the first time they sign in. Leave it empty to let in only people you invite.",
              )}
            </p>
          </Form>
        ) : null}
      </CardContent>
    </Card>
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

      {data.central ? <LogInWithBraino central={data.central} /> : null}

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
              <InvitationFields />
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
