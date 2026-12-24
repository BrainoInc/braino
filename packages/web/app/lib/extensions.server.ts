import { withClient } from "@braino/db";
import { marketplaceAction, marketplaceView } from "@braino/host/marketplace";
import { data, redirect } from "react-router";
import { beginOAuth } from "~/lib/integration-oauth.server";
import { loadModelSetup, pluginHostConnection, pluginSecretsKey } from "~/lib/model-setup.server";
import { publicOrigin } from "~/lib/public-origin.server";

/**
 * The extensions this instance installs from the marketplace, which only a
 * signed-in owner sees or changes. Someone signed out signs in and comes back
 * to the same address.
 */
export async function extensionOwner(request: Request) {
  const { pathname, search } = new URL(request.url);
  const setup = await loadModelSetup(
    request,
    `/?${new URLSearchParams({ next: `${pathname}${search}` })}`,
  );
  if (!setup.isOwner) throw new Response("Owner access required", { status: 403 });
  return { workspaceId: setup.workspace.id, userId: setup.userId };
}

/** What the owner sees: every extension the instance has, and the signed catalog's releases. */
export async function extensionsView(request: Request) {
  const owner = await extensionOwner(request);
  return { ...(await marketplaceView(withClient, owner)), origin: publicOrigin(request) };
}

/**
 * Install, update, configure, verify, connect or remove an extension. Only a
 * form posted from this instance's own pages counts, and an install names the
 * release the owner reviewed (its release key), so a link from elsewhere can't
 * install anything. Afterwards the owner lands on the extension among those
 * installed.
 */
export async function extensionsAction(request: Request) {
  const principal = await extensionOwner(request);
  if (request.method !== "POST" || request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid request origin", { status: 403 });
  const form = await request.formData();
  const plugin = String(form.get("pluginId") ?? "");
  if (form.get("intent") === "configure" && form.has("oauth"))
    return beginOAuth(request, principal, form, {
      kind: "extension",
      id: plugin,
      installationId: String(form.get("installationId") ?? ""),
      back: `/extensions/installed?${new URLSearchParams({ plugin })}`,
    });
  try {
    await marketplaceAction(withClient, principal, form, {
      host: pluginHostConnection(),
      encryptionKey: pluginSecretsKey(),
    });
  } catch (error) {
    const status =
      error && typeof error === "object" && "status" in error && typeof error.status === "number"
        ? error.status
        : 502;
    return data({ failed: true, plugin }, { status });
  }
  const query = new URLSearchParams({ saved: "1" });
  if (form.get("intent") !== "uninstall") query.set("plugin", plugin);
  return redirect(`/extensions/installed?${query}`);
}
