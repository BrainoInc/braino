import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  index("routes/_index.tsx"),
  // Guard workspace screens before their loaders and actions. Sign-in, setup,
  // callbacks and agent protocol requests must work independently of them.
  layout("routes/workspace-pages.tsx", [
    route("workspaces/:workspaceHandle/usage", "routes/workspace-usage.tsx"),
    route("admin", "routes/admin.tsx"),
    route("admin/defaults", "routes/admin.defaults.tsx"),
    route("admin/defaults/:need", "routes/admin.defaults.$need.tsx"),
    // Extensions are found on marketplace.braino.xyz alone; the instance keeps
    // what it installed, and the page the marketplace's Install button returns to.
    route("extensions/installed", "routes/extensions.installed.tsx"),
    route("extensions/install", "routes/extensions.install.tsx"),
    route("collections/connect", "routes/collections.connect.tsx"),
    route("collections/connect/:collectionId", "routes/collections.connect.$collectionId.tsx"),
    route("collections/add", "routes/collections.add.tsx"),
    route("collections/add/:listingId", "routes/collections.add.$listingId.tsx"),
    route("times", "routes/times._index.tsx"),
    route("times/:day", "routes/times.$day.tsx"),
    route("digest/:setting", "routes/digest.$setting.tsx"),
    route("collaborators", "routes/collaborators.tsx"),
    route("users/:username", "routes/users.$username.tsx"),
    route("integrations", "routes/integrations.tsx"),
    route("integrations/github-app", "routes/integrations.github-app.tsx"),
    route("integrations/github-app/own", "routes/integrations.github-app.own.tsx"),
    route("mcp-tokens", "routes/mcp-tokens.tsx"),
    route("whatsapp", "routes/whatsapp.tsx"),
    route("workspaces/:workspaceHandle/agent", "routes/workspace-agent.tsx"),
    route("agents", "routes/agents.tsx"),
    route("device", "routes/device.tsx"),
    route("oauth/authorize", "routes/oauth.authorize.tsx"),
    route("search", "routes/search.tsx"),
    route(":collectionHandle", "routes/$collectionHandle.tsx"),
    route(":collectionHandle/code/*", "routes/$collectionHandle.code.$.tsx"),
    route(":collectionHandle/settings", "routes/$collectionHandle.settings.tsx"),
    route(":collectionHandle/:nodeId", "routes/$collectionHandle.$nodeId.tsx"),
  ]),
  route("api/v1/marketplace/statistics", "routes/api.v1.marketplace.statistics.ts"),
  route("integrations/oauth", "routes/integrations.oauth.ts"),
  // The gateway verifies the complete callback path before starting Slack OAuth.
  route("integrations/slack-app/callback", "routes/plugins.slack.callback.ts"),
  // The store's old addresses, under /extensions or /plugins, lead to the
  // marketplace, or back here for the hand-offs it links to.
  route("extensions/*", "routes/extensions.moved.ts", { id: "extensions-moved" }),
  route("plugins/*", "routes/extensions.moved.ts", { id: "plugins-moved" }),
  route("onboarding/agent", "routes/onboarding.agent.ts"),
  route("onboarding", "routes/onboarding.tsx"),
  route("masthead.png", "routes/masthead[.]png.ts"),
  route("api/v1/senor-braino.json", "routes/api.v1.senor-braino[.]json.ts"),
  route("forgot-password", "routes/forgot-password.tsx"),
  route("sign-in/confirm", "routes/sign-in.confirm.tsx"),
  route("sign-in/phone", "routes/sign-in.phone.ts"),
  route("sign-in/approve", "routes/sign-in.approve.tsx"),
  // "Log in with Braino": out to the central accounts service, and back.
  route("sign-in/braino", "routes/sign-in.braino.ts"),
  route("sign-in/braino/callback", "routes/sign-in.braino.callback.tsx"),
  route("confirm-email", "routes/confirm-email.tsx"),
  route("your-name", "routes/your-name.tsx"),
  route("secure-account", "routes/secure-account.tsx"),
  route("recovery-codes", "routes/recovery-codes.tsx"),
  route("passkey-options", "routes/passkey-options.ts"),
  route("join/:token", "routes/join.$token.tsx"),
  route("reset-password/:token", "routes/reset-password.$token.tsx"),
  route("integrations/github-app/callback", "routes/integrations.github-app.callback.ts"),
  route("agents/connect", "routes/agents.connect.ts"),
  route("agents/braino-hook.mjs", "routes/agents.braino-hook[.]mjs.ts"),
  // The instructions to give an agent, and what the Braino hook reads of them
  // at each moment (?at=…). Ported from hosted Braino.
  route("agents/instructions.md", "routes/agents.instructions[.]md.ts"),
  // Where agents told to "set up Braino" probe first: each leads to /agents.
  ...[
    "docs",
    "setup",
    "agent",
    "ai",
    "getting-started",
    "install",
    "api",
    "api/docs",
    "protocol/canonical-instructions",
  ].map((path) =>
    route(path, "routes/agent-probes.ts", { id: `probe-${path.replaceAll("/", "-")}` }),
  ),
  route(
    "api/v1/workspaces/:workspaceHandle/connect.json",
    "routes/api.v1.workspaces.$workspaceHandle.connect[.]json.ts",
  ),
  route("mcp", "routes/mcp.ts"),
  route(".well-known/oauth-authorization-server", "routes/oauth-metadata-authorization-server.ts"),
  route(".well-known/oauth-protected-resource", "routes/oauth-metadata-protected-resource.ts"),
  route(
    ".well-known/oauth-protected-resource/mcp",
    "routes/oauth-metadata-protected-resource.mcp.ts",
  ),
  route("oauth/register", "routes/oauth.register.ts"),
  route("oauth/token", "routes/oauth.token.ts"),
  route("oauth/device_authorization", "routes/oauth.device-authorization.ts"),
  route("oauth/revoke", "routes/oauth.revoke.ts"),
  route("healthz", "routes/healthz.ts"),
  route("healthz/qdrant", "routes/healthz.qdrant.ts"),
  route("api/v1/search.json", "routes/api.v1.search[.]json.ts"),
  route("api/v1/workspaces/:workspaceHandle/usage.json", "routes/api.workspace-usage.ts"),
  route("api/v1/workspaces.json", "routes/api.v1.workspaces[.]json.ts"),
  route("api/v1/collections.json", "routes/api.v1.collections[.]json.ts"),
  // Data portability and agent identity (from hosted Braino). Each JSON route
  // takes the session cookie or an MCP token bearer (lib/api-auth.server).
  route("api/v1/whoami.json", "routes/api.v1.whoami[.]json.ts"),
  route("api/v1/agent-bootstrap.json", "routes/api.v1.agent-bootstrap[.]json.ts"),
  // ID-based lookup: the collection id never changes across renames.
  route(
    "api/v1/collections/:collectionId.json",
    "routes/api.v1.collections.$collectionId[.]json.ts",
  ),
  route(
    "api/v1/collections/:collectionHandle/snapshot.json",
    "routes/api.v1.collections.$collectionHandle.snapshot[.]json.ts",
  ),
  route(
    "workspaces/:workspaceHandle/export.json",
    "routes/workspaces.$workspaceHandle.export[.]json.ts",
  ),
  // Stable collection-id links. Handles can change; this resolves the id to
  // the current handle at click/request time and preserves any suffix.
  route("by-id/:collectionId", "routes/by-id.$collectionId.ts", { id: "by-id-collection" }),
  route("by-id/:collectionId/*", "routes/by-id.$collectionId.ts", {
    id: "by-id-collection-splat",
  }),
  route("api/v1/webhooks/:token", "routes/api.v1.webhooks.$token.ts"),
  route("api/v1/github/webhooks/:connectionId", "routes/api.v1.github.webhooks.$connectionId.ts"),
  route("api/v1/plugins/slack/events", "routes/api.v1.plugins.slack.events.ts"),
  route("api/v1/plugins/whatsapp/events", "routes/api.v1.plugins.whatsapp.events.ts"),
  route("api/v1/plugins/github/events", "routes/api.v1.plugins.github.events.ts"),
  route(
    ":collectionHandle/api/authoring-contract.json",
    "routes/$collectionHandle.api.authoring-contract[.]json.ts",
  ),
  route(
    ":collectionHandle/api/changesets.json",
    "routes/$collectionHandle.api.changesets[.]json.ts",
  ),
  route(":collectionHandle/status.json", "routes/$collectionHandle.status[.]json.ts"),
] satisfies RouteConfig;
