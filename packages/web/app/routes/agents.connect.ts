// /agents/connect and /workspaces/<handle>/agent: where the Braino hook and the
// MCP server's note send a person to connect their agents (the braino
// package's hook.mjs, @braino/host hook-briefings). This instance's one
// workspace connects them on its Agent access page, which leads with the one
// command, `npx braino connect`.
export function loader() {
  return new Response(null, { status: 302, headers: { Location: "/mcp-tokens" } });
}
