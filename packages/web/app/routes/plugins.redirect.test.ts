import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { matchRoutes } from "react-router";
import { describe, expect, it } from "vitest";
import { loader } from "./plugins.redirect";

const routes = readFileSync(resolve(import.meta.dirname, "../routes.ts"), "utf8");

function visit(path: string) {
  const response = loader({ request: new Request(`https://meta.braino.dev${path}`) });
  return { status: response.status, location: response.headers.get("location") };
}

describe("the old /plugins store address", () => {
  it.each([
    ["/plugins", "/extensions"],
    [
      "/plugins/marketplace?view=discover&plugin=braino.notion",
      "/extensions/marketplace?view=discover&plugin=braino.notion",
    ],
    ["/plugins/directory?lang=fr", "/extensions/directory?lang=fr"],
    ["/plugins/openai-chat", "/extensions/openai-chat"],
  ])("sends %s to %s", (from, to) => {
    expect(visit(from)).toEqual({ status: 301, location: to });
  });

  it("catches the bare /plugins address as well as the pages under it", () => {
    const config = [{ path: "plugins/slack/callback" }, { path: "plugins/*" }];
    expect(matchRoutes(config, "/plugins")?.at(-1)?.route.path).toBe("plugins/*");
    expect(matchRoutes(config, "/plugins/marketplace")?.at(-1)?.route.path).toBe("plugins/*");
    expect(matchRoutes(config, "/plugins/slack/callback")?.at(-1)?.route.path).toBe(
      "plugins/slack/callback",
    );
  });

  it("keeps Slack's registered return address on its old path", () => {
    expect(routes).toContain('route("plugins/slack/callback", "routes/plugins.slack.callback.ts")');
    expect(routes).toContain('route("plugins/*", "routes/plugins.redirect.ts")');
  });
});
