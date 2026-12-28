// /sign-in/braino/callback: where the central accounts service sends a person
// back after "Log in with Braino" (decision_01MACH9393GCHD1CE7MZ29QTPZ). The
// service has said who they are; this page decides whether they get in
// (decision_01MAC2EM1BEMA53057E774418H) and, when they don't, says why.
import { withClient } from "@braino/db";
import {
  CentralSignInError,
  type CentralSignInRefusal,
  SingleWorkspaceAlreadyInitializedError,
  admitCentralAccount,
  centralUsername,
  getSingleWorkspaceState,
  initializeSingleWorkspace,
} from "@braino/host";
import { providersManaged } from "@braino/host/marketplace";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Link, data, redirect, useLoaderData } from "react-router";
import {
  type CentralFailure,
  CentralSignInFailure,
  centralSignIn,
  clearPendingCookie,
  finishCentralSignIn,
} from "~/lib/central-sign-in.server";
import { applyManagedModels } from "~/lib/configured-models.server";
import { signedIn } from "~/lib/second-factor.server";

type Refusal = CentralFailure | CentralSignInRefusal | "setup" | "setup-token";

const REFUSALS: readonly Refusal[] = [
  "unavailable",
  "cancelled",
  "expired",
  "untrusted",
  "no_second_factor",
  "email_unverified",
  "not_invited",
  "invitation_other_email",
  "invitation_gone",
  "other_central_account",
  "removed",
  "setup",
  "setup-token",
];

interface LoaderData {
  refusal: Refusal;
  /** Whose central account was refused, so they can tell which they used. */
  email: string | null;
}

function refused(refusal: Refusal, email: string | null = null) {
  return data({ refusal, email } satisfies LoaderData, {
    status: refusal === "unavailable" ? 502 : 403,
    headers: { "Set-Cookie": clearPendingCookie(), "Cache-Control": "no-store" },
  });
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  // /sign-in/braino couldn't begin: nothing came back from the service.
  const failedToBegin = url.searchParams.get("failed");
  if (failedToBegin) {
    return refused(REFUSALS.find((known) => known === failedToBegin) ?? "unavailable");
  }
  const central = await centralSignIn();
  if (!central.client) return redirect("/");

  let finished: Awaited<ReturnType<typeof finishCentralSignIn>>;
  try {
    finished = await finishCentralSignIn(request, central.client);
  } catch (error) {
    if (error instanceof CentralSignInFailure) {
      // Why, for the operator; never the code or the statement.
      console.warn(`[log-in-with-braino] ${error.message}`);
      return refused(error.code);
    }
    throw error;
  }
  const { identity, pending } = finished;
  const state = await withClient(getSingleWorkspaceState);

  if (!state.initialized) {
    if (!pending.setup) return refused("setup");
    const setup = pending.setup;
    const ownerUsername = setup.ownerUsername || centralUsername(identity.email);
    try {
      const initialized = await withClient((client) =>
        initializeSingleWorkspace(client, {
          workspaceHandle: setup.workspaceHandle,
          workspaceName: setup.workspaceName,
          ownerEmail: identity.email,
          ownerUsername,
          ownerName: identity.name || ownerUsername,
          ownerPasswordHash: null,
          centralAccount: { issuer: identity.issuer, subject: identity.subject },
          audience: setup.audience,
        }),
      );
      if (!providersManaged()) await applyManagedModels({ now: true });
      const response = await signedIn(initialized.owner.id, "/", { central: true });
      response.headers.append("Set-Cookie", clearPendingCookie());
      return response;
    } catch (error) {
      if (error instanceof SingleWorkspaceAlreadyInitializedError) return redirect("/");
      console.warn("[log-in-with-braino] setup failed", error);
      return refused("setup", identity.email);
    }
  }

  // The owner turned the option off while this person was away signing in.
  if (!central.enabled) return refused("not_invited", identity.email);
  try {
    const admitted = await withClient((client) =>
      admitCentralAccount(client, {
        workspaceId: state.workspace.id,
        account: identity,
        invitationToken: pending.invitation ?? null,
      }),
    );
    const response = await signedIn(admitted.userId, pending.next, {
      central: true,
      offerPasskey: identity.emailProof === "email_otp",
    });
    response.headers.append("Set-Cookie", clearPendingCookie());
    return response;
  } catch (error) {
    if (error instanceof CentralSignInError) return refused(error.code, identity.email);
    throw error;
  }
}

export default function LogInWithBrainoRefused() {
  const t = useT();
  const { refusal, email } = useLoaderData() as LoaderData;
  const reason: Record<Refusal, string> = {
    unavailable: t("Braino's accounts service didn't answer. Try again in a moment."),
    cancelled: t("You didn't finish signing in with your Braino account."),
    expired: t("That sign-in took too long or was already used. Start again."),
    untrusted: t("This Braino couldn't confirm what the accounts service sent. Start again."),
    no_second_factor: t(
      "Your Braino account has no second factor yet. Add one at the accounts service, then sign in again.",
    ),
    email_unverified: t("Your Braino account's email isn't confirmed yet."),
    not_invited: t(
      "Nobody has invited this Braino account here. Ask this Braino's owner for an invitation.",
    ),
    invitation_other_email: t(
      "That invitation is for another email. Sign in with the Braino account it was sent to.",
    ),
    invitation_gone: t("This invitation has expired, was revoked, or was already used."),
    other_central_account: t(
      "This email already belongs to another Braino account here. Ask this Braino's owner to invite you again.",
    ),
    removed: t(
      "You were removed from this Braino. Ask its owner for a new invitation to come back.",
    ),
    setup: t("This Braino couldn't be set up. Open your setup link and try again."),
    "setup-token": t("The setup token isn't right. Open your setup link and try again."),
  };
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/" className="hover:underline">
          {"Braino"}
        </Link>{" "}
        › {t("Log in with Braino")}
      </nav>
      <Card>
        <CardHeader>
          <CardTitle>{t("You're not signed in")}</CardTitle>
          <CardDescription>{reason[refusal]}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          {email ? (
            <p className="text-muted-foreground">{t("You signed in as {email}.", { email })}</p>
          ) : null}
          <Link to="/" className="text-primary hover:underline">
            {t("Back to sign in")}
          </Link>
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}
