import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { matchRoutes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extensionsMovedTo, loader } from "./extensions.moved";

const routes = readFileSync(resolve(import.meta.dirname, "../routes.ts"), "utf8");
const origin = "https://studio.example.org";
const to = (path: string) => extensionsMovedTo(new URL(path, origin), origin);
const marketplace = (query = "") =>
  `https://marketplace.braino.dev/?${query}${query ? "&" : ""}workspace=https%3A%2F%2Fstudio.example.org`;

afterEach(() => vi.unstubAllEnvs());

// Okiemute, 2026-12-08: "There is no way we should have 2 pages for an
// extension." Extensions are found on marketplace.braino.dev alone
// (decision_01M9B6JG2RQZWKDR34M6P7TZG7).
describe("the instance's old extension store", () => {
  it.each([
    ["/extensions", marketplace()],
    ["/extensions/", marketplace()],
    ["/extensions/directory", marketplace()],
    [
      "/extensions/directory?view=discover&plugin=braino.notion",
      marketplace("view=discover&plugin=braino.notion"),
    ],
    ["/extensions/directory?view=publish", marketplace("view=publish")],
    ["/extensions/marketplace", marketplace()],
    ["/extensions/marketplace?view=discover", marketplace()],
    ["/extensions/marketplace?view=publish&plugin=braino.notion", marketplace("view=publish")],
    ["/extensions/something/else", marketplace()],
    ["/plugins", marketplace()],
    ["/plugins/directory?lang=fr", marketplace()],
  ])("sends %s to the marketplace", (from, expected) => {
    expect(to(from)).toBe(expected);
  });

  it("carries the instance's address only when it is HTTPS, which the marketplace accepts", () => {
    expect(
      extensionsMovedTo(new URL("http://localhost:3000/extensions"), "http://localhost:3000"),
    ).toBe("https://marketplace.braino.dev/");
  });

  it("brings the marketplace's Install button back to this instance's confirmation", () => {
    expect(to("/extensions/marketplace?view=discover&plugin=braino.notion")).toBe(
      "/extensions/install?plugin=braino.notion",
    );
    expect(to("/plugins/marketplace?plugin=braino.notion")).toBe(
      "/extensions/install?plugin=braino.notion",
    );
  });

  it("keeps what the instance installed on its own page", () => {
    expect(to("/extensions/marketplace?view=installed")).toBe("/extensions/installed");
    expect(to("/extensions/marketplace?view=installed&plugin=braino.notion")).toBe(
      "/extensions/installed?plugin=braino.notion",
    );
  });

  it("opens a built-in provider, which the marketplace links to, where it is chosen", () => {
    expect(to("/extensions/openai-chat")).toBe("/admin/defaults/chat?provider=openai-chat");
    expect(to("/plugins/slack")).toBe("/admin/defaults/team-chat?provider=slack");
  });

  it("answers with a permanent redirect from the configured public address", () => {
    vi.stubEnv("BRAINO_PUBLIC_HOST", origin);
    const response = loader({ request: new Request("http://10.0.0.5:3000/extensions") });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe(marketplace());
  });

  it("catches the bare addresses as well as the pages under them, but not what stays", () => {
    const config = [
      { path: "extensions/installed" },
      { path: "extensions/install" },
      { path: "integrations/slack-app/callback" },
      { path: "extensions/*" },
      { path: "plugins/*" },
    ];
    const route = (path: string) => matchRoutes(config, path)?.at(-1)?.route.path;
    expect(route("/extensions")).toBe("extensions/*");
    expect(route("/extensions/marketplace")).toBe("extensions/*");
    expect(route("/plugins")).toBe("plugins/*");
    expect(route("/extensions/installed")).toBe("extensions/installed");
    expect(route("/extensions/install")).toBe("extensions/install");
    expect(route("/integrations/slack-app/callback")).toBe("integrations/slack-app/callback");
  });

  it("registers the exact Slack return address required by the gateway", () => {
    expect(routes).toContain(
      'route("integrations/slack-app/callback", "routes/plugins.slack.callback.ts")',
    );
    expect(routes).toContain('route("plugins/*", "routes/extensions.moved.ts"');
    expect(routes).not.toContain("plugins.marketplace.tsx");
    expect(routes).not.toContain("plugins.directory.tsx");
  });
});
