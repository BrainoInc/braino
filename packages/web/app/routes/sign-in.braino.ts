// /sign-in/braino: where "Log in with Braino" begins
// (decision_01MACH9393GCHD1CE7MZ29QTPZ). A GET sends the person to the central
// accounts service to sign in, to come back to /sign-in/braino/callback; with
// ?invitation=<token> they come back to join from that invitation. The setup
// form posts here instead when the owner creates this Braino with their
// central account: the setup token is checked now, before they leave.
import { withClient } from "@braino/db";
import { getSingleWorkspaceState } from "@braino/host";
import { redirect } from "react-router";
import { beginCentralSignIn, centralSignIn } from "~/lib/central-sign-in.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { safeReturnPath } from "~/lib/safe-return-path";
import { setupAudience } from "~/lib/setup-link";
import { setupTokenError } from "~/lib/setup-token.server";

function failed(reason: string): Response {
  return redirect(`/sign-in/braino/callback?failed=${reason}`);
}

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) return redirect("/");
  const central = await centralSignIn();
  if (!central.offered || !central.client) return redirect("/");
  const invitation = url.searchParams.get("invitation")?.trim() || undefined;
  try {
    const begun = await beginCentralSignIn(request, central.client, {
      next: safeReturnPath(url.searchParams.get("next")),
      ...(invitation ? { invitation } : {}),
    });
    return redirect(begun.location, { headers: { "Set-Cookie": begun.cookie } });
  } catch {
    return failed("unavailable");
  }
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export async function action({ request }: { request: Request }) {
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyError) return failed("setup");
    throw error;
  }
  const state = await withClient(getSingleWorkspaceState);
  if (state.initialized) return redirect("/");
  const central = await centralSignIn();
  if (!central.client) return redirect("/");
  // Only someone holding the setup token creates this Braino, however they
  // sign in.
  if (setupTokenError(text(form, "setup_token"))) return failed("setup-token");
  const workspaceName = text(form, "workspace_name");
  const workspaceHandle = text(form, "workspace_handle").toLowerCase();
  const ownerUsername = text(form, "owner_username").toLowerCase();
  if (
    !workspaceName ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(workspaceHandle) ||
    (ownerUsername && !/^[a-z0-9][a-z0-9_-]*$/.test(ownerUsername))
  ) {
    return failed("setup");
  }
  try {
    const begun = await beginCentralSignIn(request, central.client, {
      next: "/",
      setup: {
        workspaceName,
        workspaceHandle,
        ownerUsername,
        audience: setupAudience(text(form, "workspace_audience")),
      },
    });
    return redirect(begun.location, { headers: { "Set-Cookie": begun.cookie } });
  } catch {
    return failed("unavailable");
  }
}
