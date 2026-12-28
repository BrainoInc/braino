import { withClient } from "@braino/db";
import {
  clearPasswordSignInAttempts,
  getSingleWorkspaceState,
  initializeSingleWorkspace,
  reservePasswordSignInAttempt,
} from "@braino/host";
import { providersManaged } from "@braino/host/marketplace";
import { getWorkspaceModelPluginReadiness } from "@braino/host/model-plugins";
import { useT } from "@braino/shared/i18n/react";
import { type AgentSetupView, AgentSteps } from "@braino/ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { PageHeader } from "@braino/ui";
import { NarrowPageMain, PageMain } from "@braino/ui";
import { useEffect, useRef, useState } from "react";
import { Form, Link, redirect, useActionData, useLoaderData } from "react-router";
import { Orbit } from "~/components/orbit";
import { PasskeyOffer } from "~/components/passkey-offer";
import { SetupComplete, WaitForAgent } from "~/components/wait-for-agent";
import { centralSignIn, registrationIssuer } from "~/lib/central-sign-in.server";
import { applyManagedModels, managedModels } from "~/lib/configured-models.server";
import { getCurrentUser } from "~/lib/current-user.server";
import { MARKETPLACE_URL } from "~/lib/marketplace";
import { MODEL_KINDS } from "~/lib/model-plugin-catalog";
import { memberSetup } from "~/lib/onboarding.server";
import { type OrbitActivity, type OrbitLinks, type OrbitRange, orbitRange } from "~/lib/orbit";
import { loadOrbitActivity, loadOrbitLinks, sizeCollections } from "~/lib/orbit.server";
import { hashPassword, passwordError, verifyPassword } from "~/lib/password.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";
import { accountById, afterPassword, signedIn } from "~/lib/second-factor.server";
import { clearSessionCookie, readPass } from "~/lib/session.server";
import { type SetupLink, readSetupLink, setupAudience } from "~/lib/setup-link";
import { setupTokenError } from "~/lib/setup-token.server";
import { passwordAttemptBuckets } from "~/lib/sign-in.server";
import { metaTranslator, requestTranslator } from "~/locales/catalog";

interface DashboardCollection {
  id: string;
  handle: string;
  template: string | null;
  visibility: "public" | "private";
  items: number;
}

interface WorkspaceView {
  id: string;
  handle: string;
  name: string;
  constitution: string;
}

type LoaderData =
  | { screen: "agent"; view: AgentSetupView; owner: boolean }
  /** `modelsToChoose`: how many of the two models this deployment leaves the owner to set up. */
  | { screen: "setup"; modelsToChoose: number; central: boolean; managed: boolean }
  /** `central`: whether "Log in with Braino" is offered. */
  | { screen: "signin"; workspaceName: string; next: string; central: boolean }
  | {
      screen: "dashboard";
      passkeyUrl?: string;
      workspace: WorkspaceView;
      user: { id: string; email: string; username: string; name: string };
      collections: DashboardCollection[];
      range: OrbitRange;
      links: Promise<OrbitLinks>;
      activity: Promise<OrbitActivity>;
    };

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: "Braino" }, { name: "description", content: t("Decisions that stay aligned.") }];
}

export async function loader({ request }: { request: Request }): Promise<LoaderData> {
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) {
    // Before setup only a deployment that names its accounts client can offer
    // the owner their central account.
    const central = Boolean((await centralSignIn()).client);
    if (providersManaged()) return { screen: "setup", modelsToChoose: 0, central, managed: true };
    const models = await managedModels();
    return {
      screen: "setup",
      managed: false,
      modelsToChoose: MODEL_KINDS.filter((kind) => !models[kind]).length,
      central,
    };
  }
  const user = await getCurrentUser(request);
  if (!user) {
    return {
      screen: "signin",
      workspaceName: state.workspace.name,
      next: safeReturnPath(new URL(request.url).searchParams.get("next")),
      central: (await centralSignIn()).offered,
    };
  }
  // The managed gateway starts in the background. Collection setup and the
  // dashboard work before it is ready.
  if (!providersManaged()) {
    const readiness = () =>
      withClient((client) => getWorkspaceModelPluginReadiness(client, state.workspace.id));
    let modelPlugins = await readiness();
    if (!modelPlugins.ready && (await applyManagedModels())) modelPlugins = await readiness();
    if (!modelPlugins.ready) throw redirect("/admin/defaults");
  }
  const range = orbitRange(new URL(request.url).searchParams.get("range"));
  return withClient(async (client) => {
    const workspaceResult = await client.query<WorkspaceView>(
      "SELECT id, handle, name, constitution FROM workspaces WHERE id = $1",
      [state.workspace.id],
    );
    const workspace = workspaceResult.rows[0];
    if (!workspace) throw new Error("The Braino workspace is missing.");
    const member = await memberSetup(client, workspace, user);
    if (!member) throw new Response("Workspace access required.", { status: 403 });
    if (member.step) throw redirect("/onboarding");
    if (member.agent) return { screen: "agent", view: member.agent, owner: member.owner };
    const collections = await sizeCollections(client, workspace.id);
    const [links, activity] = await Promise.all([
      loadOrbitLinks(client, collections),
      loadOrbitActivity(client, { collections, workspaceId: workspace.id, range }),
    ]);
    return {
      screen: "dashboard",
      ...(readPass(request, "session")?.offerPasskey && providersManaged()
        ? { passkeyUrl: `${registrationIssuer()}/secure-account?change=passkey` }
        : {}),
      workspace,
      user,
      collections,
      range,
      links: Promise.resolve(links),
      activity: Promise.resolve(activity),
    };
  });
}

function rawText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function text(form: FormData, name: string): string {
  return rawText(form, name).trim();
}

function formError(error: string): { error: string } {
  return { error };
}

export async function action({ request }: { request: Request }) {
  const t = await requestTranslator(request);
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) {
      return formError(t(error.message));
    }
    throw error;
  }
  const intent = text(form, "intent");
  if (intent === "signout") {
    return redirect("/", { headers: { "Set-Cookie": clearSessionCookie() } });
  }

  const state = await withClient(getSingleWorkspaceState);
  if (intent === "setup") {
    if (state.initialized) return formError(t("Braino is already initialized."));
    const invalidSetupToken = setupTokenError(text(form, "setup_token"));
    // A refused link needs a fresh Console link or, on a self-hosted Braino, manual entry.
    if (invalidSetupToken) return { ...formError(t(invalidSetupToken)), tokenRefused: true };
    const password = rawText(form, "password");
    const error = passwordError(password, t);
    if (error) return formError(error);
    try {
      const ownerPasswordHash = await hashPassword(password);
      const initialized = await withClient((client) =>
        initializeSingleWorkspace(client, {
          workspaceHandle: text(form, "workspace_handle"),
          workspaceName: text(form, "workspace_name"),
          ownerEmail: text(form, "owner_email"),
          ownerUsername: text(form, "owner_username"),
          ownerName: text(form, "owner_name"),
          ownerPasswordHash,
          audience: setupAudience(text(form, "workspace_audience")),
        }),
      );
      // A deployment that names its models has them in use before the owner's first page.
      if (!providersManaged()) await applyManagedModels({ now: true });
      // Signed in with the password just chosen, which the root then holds at
      // /secure-account until the owner sets up a second factor.
      return signedIn(initialized.owner.id, "/", { passwordGiven: true });
    } catch (caught) {
      return formError(caught instanceof Error ? t(caught.message) : t("Setup failed."));
    }
  }

  if (intent === "signin") {
    if (!state.initialized) return formError(t("Finish setup first."));
    const email = text(form, "email").toLowerCase();
    const password = rawText(form, "password");
    const attemptBuckets = passwordAttemptBuckets(request, email);
    const signIn = await withClient(async (client) => {
      const result = await client.query<{
        id: string;
        password_hash: string | null;
        stamp: string;
      }>(
        `SELECT u.id, u.password_hash, u.stamp
           FROM users u
           JOIN workspace_users wu ON wu.user_id = u.id
          WHERE lower(u.email) = $1 AND wu.workspace_id = $2 AND u.deactivated_at IS NULL
          LIMIT 1`,
        [email, state.workspace.id],
      );
      return {
        account: result.rows[0] ?? null,
        reservation: await reservePasswordSignInAttempt(client, attemptBuckets),
      };
    });
    if (!signIn.reservation.allowed) {
      return formError(t("Too many sign-in attempts. Try again later."));
    }
    if (
      !(await verifyPassword(password, signIn.account?.password_hash ?? null)) ||
      !signIn.account
    ) {
      return formError(t("Email or password is incorrect."));
    }
    await withClient((client) => clearPasswordSignInAttempts(client, attemptBuckets));
    // The first of two steps (decision_01M64JTHX33N5YJG802NW7Q0YD): the second
    // factor comes next, on a remembered device not at all.
    const account = await accountById(signIn.account.id);
    if (!account) return formError(t("Email or password is incorrect."));
    return afterPassword(request, account, safeReturnPath(text(form, "next")));
  }

  return formError(t("Unknown action."));
}

export default function Home() {
  const data = useLoaderData() as LoaderData;
  const t = useT();
  const actionData = useActionData() as { error?: string; tokenRefused?: boolean } | undefined;

  if (data.screen === "setup") {
    return (
      <Setup error={actionData?.error} tokenRefused={actionData?.tokenRefused === true} {...data} />
    );
  }
  if (data.screen === "signin") {
    return (
      <SignIn
        workspaceName={data.workspaceName}
        next={data.next}
        central={data.central}
        error={actionData?.error}
      />
    );
  }
  if (data.screen === "agent")
    return (
      <NarrowPageMain className="space-y-4 py-8">
        <AgentSteps view={data.view} wait={<WaitForAgent view={data.view} />} />
        {data.owner ? (
          <Link className="text-sm text-primary" to="/collections/connect">
            {t("Connect your apps")}
          </Link>
        ) : null}
      </NarrowPageMain>
    );
  return (
    <>
      <WorkspaceHome data={data} />
      <SetupComplete handle={data.workspace.handle} />
    </>
  );
}

function Breadcrumb({ children }: { children: React.ReactNode }) {
  return (
    <nav className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
      <Link to="/" className="hover:underline">
        {"Braino"}
      </Link>
      <span aria-hidden>›</span>
      <span>{children}</span>
    </nav>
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

function ErrorMessage({ error }: { error?: string }) {
  return error ? (
    <p className="text-xs text-destructive" role="alert">
      {error}
    </p>
  ) : null;
}

function Setup({
  error,
  tokenRefused,
  modelsToChoose,
  central,
  managed,
}: Extract<LoaderData, { screen: "setup" }> & { error?: string; tokenRefused: boolean }) {
  const t = useT();
  // A setup link brings the token, and may bring answers already given where the link was made.
  const [withAccount, setWithAccount] = useState(central && !error);
  // undefined until the browser checks the fragment, null for a direct visit.
  const [link, setLink] = useState<SetupLink | null>();
  useEffect(() => {
    const found = readSetupLink(window.location.hash);
    // A repeated effect sees the address after we cleared it. Keep the original link.
    setLink((current) => current ?? found);
    if (!found) return;
    // The token is a secret: take it out of the address bar and this tab's history.
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
  }, []);
  const tokenFromLink = link != null && !tokenRefused;
  // The Console already collected these answers. Use the same local POST as
  // the manual form so the server verifies the token and Accounts verifies the owner.
  const name = link?.values.workspace_name;
  const handle = link?.values.workspace_handle;
  // Asked where the link was made, so the guide does not ask it again.
  const audience = link?.values.workspace_audience;
  const automatic =
    managed &&
    central &&
    !error &&
    tokenFromLink &&
    name &&
    handle &&
    /^[a-z0-9][a-z0-9_-]*$/.test(handle);
  const accountForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (automatic) accountForm.current?.requestSubmit();
  }, [automatic]);

  if (managed && (link === undefined || automatic)) {
    return (
      <NarrowPageMain className="py-10">
        <output>{t("Connecting…")}</output>
        {automatic && (
          <form ref={accountForm} method="post" action="/sign-in/braino" hidden>
            <input type="hidden" name="setup_token" value={link.token} />
            <input type="hidden" name="workspace_name" value={name} />
            <input type="hidden" name="workspace_handle" value={handle} />
            {audience ? <input type="hidden" name="workspace_audience" value={audience} /> : null}
          </form>
        )}
      </NarrowPageMain>
    );
  }
  // The Console supplies the token. Only self-hosted owners can enter one manually.
  if (managed && !tokenFromLink) {
    return (
      <NarrowPageMain className="space-y-4 py-10">
        <PageHeader
          breadcrumb={<Breadcrumb>{t("Setup")}</Breadcrumb>}
          title={t("Create your Braino")}
        />
        <a className="inline-block text-primary hover:underline" href="https://console.braino.dev/">
          {t("Open the Braino Console to continue setup")}
        </a>
      </NarrowPageMain>
    );
  }
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <PageHeader
        breadcrumb={<Breadcrumb>{modelsToChoose > 0 ? t("Step 1 of 2") : t("Setup")}</Breadcrumb>}
        title={t("Create your Braino")}
      >
        <p className="text-xs text-muted-foreground">
          {modelsToChoose > 1
            ? t(
                "Set up the owner and workspace. Next, you will set up the two models Braino needs.",
              )
            : modelsToChoose === 1
              ? t(
                  "Set up the owner and workspace. Next, you will set up the one model Braino still needs.",
                )
              : t("Set up your account and workspace. Next, choose how you’ll use Braino.")}
        </p>
      </PageHeader>
      <Card>
        <CardContent className="pt-4">
          <Form
            method="post"
            action={withAccount ? "/sign-in/braino" : undefined}
            reloadDocument={withAccount}
            className="space-y-4"
          >
            {withAccount ? null : <input type="hidden" name="intent" value="setup" />}
            {tokenFromLink ? <input type="hidden" name="setup_token" value={link.token} /> : null}
            {audience ? <input type="hidden" name="workspace_audience" value={audience} /> : null}
            {/* Keyed on the link so the answers it brings fill fields the server rendered empty. */}
            <div key={link ? "link" : "plain"} className="grid gap-3">
              <Field
                label={t("Workspace name")}
                name="workspace_name"
                defaultValue={link?.values.workspace_name}
                required
              />
              <Field
                label={t("Workspace handle")}
                name="workspace_handle"
                defaultValue={link?.values.workspace_handle}
                required
                pattern="[a-z0-9][a-z0-9_-]*"
                placeholder={"my-workspace"}
              />
              {tokenFromLink ? null : (
                <Field
                  label={t("Setup token")}
                  name="setup_token"
                  type="password"
                  autoComplete="off"
                  required
                />
              )}
              {withAccount ? null : (
                <>
                  <Field
                    label={t("Your name")}
                    name="owner_name"
                    defaultValue={link?.values.owner_name}
                    required
                  />
                  <Field
                    label={t("Username")}
                    name="owner_username"
                    defaultValue={link?.values.owner_username}
                    required
                    pattern="[a-z0-9][a-z0-9_-]*"
                  />
                  <Field
                    label={t("Email")}
                    name="owner_email"
                    type="email"
                    defaultValue={link?.values.owner_email}
                    required
                  />
                  <Field
                    label={t("Password")}
                    name="password"
                    type="password"
                    minLength={12}
                    maxLength={200}
                    autoComplete="new-password"
                    required
                  />
                </>
              )}
            </div>
            <ErrorMessage error={error} />
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                {withAccount ? t("Create with your Braino account") : t("Create workspace")}
              </button>
              {central ? (
                <button
                  type="button"
                  onClick={() => setWithAccount(!withAccount)}
                  className="rounded-md border border-border px-4 py-2 text-sm font-semibold text-foreground hover:bg-secondary"
                >
                  {withAccount
                    ? t("Create with a password instead")
                    : t("Create with your Braino account")}
                </button>
              ) : null}
            </div>
          </Form>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}

function SignIn({
  workspaceName,
  next,
  central,
  error,
}: {
  workspaceName: string;
  next: string;
  central: boolean;
  error?: string;
}) {
  const t = useT();
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <Breadcrumb>{t("Sign in")}</Breadcrumb>
      <Card>
        <CardHeader>
          <CardTitle>{t("Sign in")}</CardTitle>
          <CardDescription>
            {t("Type the email and password of your Braino account.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {central ? (
            <div className="mb-4 space-y-3">
              {/* A plain link: it leaves for the accounts service, so the app's router must not take it. */}
              <a
                href={`/sign-in/braino${next === "/" ? "" : `?next=${encodeURIComponent(next)}`}`}
                className="neu-button flex w-full items-center justify-center rounded-md bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                {t("Log in with Braino")}
              </a>
              <p className="text-center text-[11px] text-muted-foreground">
                {t("Or sign in with this Braino's own password:")}
              </p>
            </div>
          ) : null}
          <Form method="post" className="space-y-3">
            <input type="hidden" name="intent" value="signin" />
            <input type="hidden" name="next" value={next} />
            <Field label={t("Email")} name="email" type="email" autoComplete="username" required />
            <Field
              label={t("Password")}
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
            <button
              type="submit"
              className="neu-button flex w-full items-center justify-center rounded-md bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
            >
              {t("Sign in")}
            </button>
            <ErrorMessage error={error} />
          </Form>
          <p className="mt-3 flex flex-wrap gap-4 text-xs">
            <Link to="/forgot-password" className="text-primary hover:underline">
              {t("Forgot your password?")}
            </Link>
            <a href={MARKETPLACE_URL} className="text-primary hover:underline">
              {t("Extension marketplace")}
            </a>
          </p>
          <p className="mt-4 font-mono text-[11px] text-muted-foreground">{workspaceName}</p>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}

function WorkspaceHome({ data }: { data: Extract<LoaderData, { screen: "dashboard" }> }) {
  const t = useT();
  const paragraphs = data.workspace.constitution
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  return (
    <PageMain className="space-y-6 py-6">
      <PageHeader
        title={data.workspace.handle}
        actions={
          <>
            <Link to="/collections/add" className={workspaceActionClass}>
              {t("Add a collection")}
            </Link>
            <Link to="/integrations" className={workspaceActionClass}>
              {t("Sources")}
            </Link>
            <Link to="/times" className={workspaceActionClass}>
              {t("Times")}
            </Link>
            <Link
              to={`/workspaces/${data.workspace.handle}/usage`}
              className={workspaceActionClass}
            >
              {t("Usage")}
            </Link>
            <Link to="/admin" className={workspaceActionClass}>
              {t("Settings")}
            </Link>
            <Link to="/extensions/installed" className={workspaceActionClass}>
              {t("Extensions")}
            </Link>
            <Link to="/collaborators" className={workspaceActionClass}>
              {t("Collaborators")}
            </Link>
            <Link to="/mcp-tokens" className={workspaceActionClass}>
              {t("Agent access")}
            </Link>
          </>
        }
      >
        <p className="font-mono text-xs text-muted-foreground">{data.workspace.id}</p>
      </PageHeader>

      {data.passkeyUrl && <PasskeyOffer userId={data.user.id} url={data.passkeyUrl} />}
      <section>
        <Orbit
          workspace={data.workspace}
          collections={data.collections.map(({ id: _id, ...collection }) => collection)}
          links={data.links}
          activity={data.activity}
          range={data.range}
        />
      </section>

      <div className="grid grid-cols-1 gap-6 @4xl:grid-cols-[minmax(0,1fr)_420px]">
        <Card>
          <CardContent className="px-6 py-7 @xl:px-10 @xl:py-9">
            <article>
              <h2 className="text-center font-serif text-lg font-semibold uppercase tracking-[0.2em] @sm:text-2xl @sm:tracking-[0.25em]">
                {t("Constitution")}
              </h2>
              <p className="mt-1 text-center font-serif text-[11px] uppercase tracking-[0.3em] text-muted-foreground">
                {t("of {workspace}", { workspace: data.workspace.handle })}
              </p>
              <div className="mx-auto mt-4 h-px w-24 bg-border" />
              {paragraphs.length ? (
                <div className="mt-6 space-y-4 hyphens-auto font-serif text-sm leading-7 @xl:text-justify">
                  {paragraphs.map((paragraph, index) => (
                    <p
                      key={paragraph}
                      className={
                        index === 0
                          ? "flow-root first-letter:float-start first-letter:me-2 first-letter:mt-1 first-letter:text-5xl first-letter:font-semibold first-letter:leading-none"
                          : undefined
                      }
                    >
                      {paragraph}
                    </p>
                  ))}
                </div>
              ) : (
                <p className="mt-6 text-center font-serif text-sm italic text-muted-foreground">
                  {t("No constitution has been written yet.")}
                </p>
              )}
            </article>
          </CardContent>
        </Card>

        <aside className="min-w-0 space-y-4">
          <Form method="get" action="/search" className="space-y-2">
            <label htmlFor="workspace-brief" className="block text-sm font-semibold">
              {t("What applies to…?")}
            </label>
            <div className="flex gap-2">
              <input
                id="workspace-brief"
                name="q"
                type="search"
                placeholder={t("Search this workspace")}
                className="w-full rounded-md px-4 py-2.5 text-sm outline-none focus:border-primary"
              />
              <button type="submit" className={workspaceActionClass}>
                {t("Ask")}
              </button>
            </div>
          </Form>
          <Card>
            <CardContent className="p-5 text-xs text-muted-foreground">
              {t("Signed in as {name}", { name: data.user.name })}
            </CardContent>
          </Card>
        </aside>
      </div>
    </PageMain>
  );
}

const workspaceActionClass = "neu-button shrink-0 rounded-md px-3 py-1.5 text-xs font-semibold";
