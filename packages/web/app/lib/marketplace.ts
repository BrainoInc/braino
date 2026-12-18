/**
 * The extension marketplace, where extensions are found and published. An
 * instance has no store of its own (decision_01M9B6JG2RQZWKDR34M6P7TZG7): the
 * marketplace sends an owner back here to install one
 * (routes/extensions.install.tsx), and the instance manages what it installed
 * (routes/extensions.installed.tsx). Pure.
 */
export const MARKETPLACE_URL = "https://marketplace.braino.dev";

/**
 * A page of the marketplace: its front page, or the one `query` asks for.
 * `workspace` is this instance's public origin, so the marketplace's Install
 * button can send the owner back here without asking for the address. The
 * marketplace only takes HTTPS addresses, so a plain-HTTP origin (a local
 * instance) is left out.
 */
export function marketplaceUrl(query?: {
  view?: string;
  plugin?: string;
  workspace?: string | undefined;
}): string {
  const params = new URLSearchParams();
  if (query?.view) params.set("view", query.view);
  if (query?.plugin) params.set("plugin", query.plugin);
  if (query?.workspace?.startsWith("https://")) params.set("workspace", query.workspace);
  return `${MARKETPLACE_URL}/${params.size > 0 ? `?${params}` : ""}`;
}
