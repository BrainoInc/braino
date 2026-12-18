import { redirect } from "react-router";
import { marketplaceUrl } from "~/lib/marketplace";
import { defaultsPath, needOfPlugin, pluginPageId } from "~/lib/plugin-catalog";
import { publicOrigin } from "~/lib/public-origin.server";

/**
 * Where an address of the store this instance used to keep leads now.
 *
 * Okiemute, 2026-12-08: "There is no way we should have 2 pages for an
 * extension." Extensions are found on the marketplace alone
 * (decision_01M9B6JG2RQZWKDR34M6P7TZG7), so the store's pages, under /extensions
 * or their older /plugins names, go there, carrying this instance's address
 * (`origin`) so the marketplace can send the owner back to install.
 *
 * Two addresses stay hand-offs into this instance, because the marketplace
 * links to them: `/extensions/marketplace?plugin=<id>` is its Install button
 * (every released instance has it), and `/extensions/<built-in>` is its "Open
 * in workspace" for a provider that ships with Braino. The installed view
 * keeps its place at /extensions/installed.
 */
export function extensionsMovedTo(url: URL, origin: string): string {
  const path = url.pathname.replace(/^\/plugins(?=\/|$)/, "/extensions").replace(/\/+$/, "");
  const view = url.searchParams.get("view");
  const plugin = url.searchParams.get("plugin") ?? "";
  const marketplace = (query?: { view?: string; plugin?: string }) =>
    marketplaceUrl({ ...query, workspace: origin });
  if (path === "/extensions/marketplace") {
    if (view === "installed")
      return `/extensions/installed${plugin ? `?${new URLSearchParams({ plugin })}` : ""}`;
    if (plugin && view !== "publish")
      return `/extensions/install?${new URLSearchParams({ plugin })}`;
  }
  if (path === "/extensions/marketplace" || path === "/extensions/directory") {
    if (view === "publish") return marketplace({ view });
    if (plugin) return marketplace({ view: "discover", plugin });
    return marketplace();
  }
  const builtIn = pluginPageId(/^\/extensions\/([^/]+)$/.exec(path)?.[1]);
  if (builtIn) return defaultsPath(needOfPlugin(builtIn), builtIn);
  return marketplace();
}

export function loader({ request }: { request: Request }) {
  return redirect(extensionsMovedTo(new URL(request.url), publicOrigin(request)), 301);
}
