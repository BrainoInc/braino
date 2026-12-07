import { redirect } from "react-router";

// Plugins are what a workspace adds from the marketplace. The providers that
// ship with Braino are chosen in Admin › Defaults.
export function loader() {
  throw redirect("/extensions/marketplace");
}
