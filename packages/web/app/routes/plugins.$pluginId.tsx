import { redirect } from "react-router";
import { defaultsPath, needOfPlugin, pluginPageId } from "~/lib/plugin-catalog";

/**
 * A built-in plugin's stable address. Public plugin directories link here
 * without knowing a workspace's version; it leads to where the provider is
 * chosen.
 */
export function loader({ params }: { params: { pluginId?: string } }) {
  const id = pluginPageId(params.pluginId);
  if (!id) throw new Response("Not found", { status: 404 });
  throw redirect(defaultsPath(needOfPlugin(id), id));
}
