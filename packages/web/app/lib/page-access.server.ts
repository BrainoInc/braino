import { withClient } from "@braino/db";
import { getSingleWorkspaceState } from "@braino/host";
import { getWorkspaceModelPluginReadiness } from "@braino/host/model-plugins";
import { createContext, redirect } from "react-router";
import { type CurrentUser, getCurrentUser } from "./current-user.server";
import { memberSetup, requireSetup } from "./onboarding.server";
import { publicOrigin } from "./public-origin.server";

interface PageAccess {
  initialized: boolean;
  user: CurrentUser | null;
  isOwner: boolean;
  modelsReady: boolean;
  onboarding: boolean;
  /** This instance's public address, which the marketplace link carries back for installs. */
  origin?: string;
}

/**
 * The pages someone signed in without a second factor may still open; every
 * other page sends them to /secure-account first, to come back after
 * (decision_01M644G6E43RGT50NFWW92CM08). Signing out posts to /, whose action
 * runs before this loader. Resource routes (the API, MCP, webhooks) never run
 * it, so agents and integrations keep answering.
 */
const UNSECURED_PAGES = [
  "/secure-account",
  "/recovery-codes",
  "/sign-in/confirm",
  "/sign-in/approve",
  "/sign-in/braino/callback",
];

/**
 * Then anyone without a name gives it, so everything that names a person, and
 * draws their initials where there's no room for a name, can (Alexander,
 * 2026-11-16: "Every person needs to have a name."; ported from Hosted Braino's
 * root).
 */
const UNNAMED_PAGES = [...UNSECURED_PAGES, "/your-name", "/confirm-email"];

export const pageAccessContext = createContext<PageAccess | null>(null);

export async function pageAccess(request: Request): Promise<PageAccess> {
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) {
    return {
      initialized: false,
      user: null,
      isOwner: false,
      modelsReady: false,
      onboarding: false,
    };
  }
  const user = await getCurrentUser(request);
  const url = new URL(request.url);
  const here = encodeURIComponent(`${url.pathname}${url.search}`);
  if (user && !user.hasSecondFactor && !UNSECURED_PAGES.includes(url.pathname)) {
    throw redirect(`/secure-account?next=${here}`);
  }
  if (user && !user.hasName && !UNNAMED_PAGES.includes(url.pathname)) {
    throw redirect(`/your-name?next=${here}`);
  }
  const modelsReady = (
    await withClient((client) => getWorkspaceModelPluginReadiness(client, state.workspace.id))
  ).ready;
  const member = user
    ? await withClient((client) => memberSetup(client, state.workspace, user))
    : null;
  const onboarding = Boolean(member?.step || member?.agent);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (member && onboarding && !UNNAMED_PAGES.includes(path)) {
    requireSetup(member, modelsReady, path);
  }
  return {
    initialized: true,
    user,
    modelsReady,
    origin: publicOrigin(request),
    isOwner: member?.owner ?? false,
    onboarding,
  };
}
