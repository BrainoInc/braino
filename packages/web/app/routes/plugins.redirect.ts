import { redirect } from "react-router";

/** The store moved from /plugins to /extensions; old bookmarks and directory links land on the same page. */
export function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/plugins(?=\/|$)/, "/extensions");
  return redirect(`${path}${url.search}`, 301);
}
