import type { MiddlewareFunction } from "react-router";
import { pageAccess, pageAccessContext } from "~/lib/page-access.server";
export { Outlet as default } from "react-router";

// A partial navigation can request just the leaf loader. Run the same check
// there and before form actions, sharing the result with the root on a GET.
export const middleware: MiddlewareFunction[] = [
  async ({ request, context }) => {
    context.set(pageAccessContext, await pageAccess(request));
  },
];
