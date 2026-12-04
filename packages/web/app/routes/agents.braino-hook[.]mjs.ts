// GET /agents/braino-hook.mjs: the Braino hook script, from the braino
// package, which `braino connect` saves for every agent it sets up. Public.
import script from "braino/hook.mjs?raw";

export function loader() {
  return new Response(script, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=600",
    },
  });
}
