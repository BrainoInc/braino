import { workspaceUsageResponse } from "@braino/host";
import { getApiPrincipal } from "~/lib/api-auth.server";

export async function loader({
  request,
  params,
}: { request: Request; params: { workspaceHandle: string } }) {
  const user = await getApiPrincipal(request);
  return workspaceUsageResponse(new URL(request.url), params.workspaceHandle, user?.userId ?? null);
}
