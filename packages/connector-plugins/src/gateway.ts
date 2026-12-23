import type { ConnectorFetcher } from "@braino/plugin-runtime";

const proxies = new WeakSet<ConnectorFetcher>();
export const isGatewayFetcher = (fetcher: ConnectorFetcher) => proxies.has(fetcher);

// Never hand the grant to provider code, even as a bearer token. Retain the
// normal adapters so subsequent syncs use the same path as initial imports.
export function connectionInput<T extends { credential: string; fetcher: ConnectorFetcher }>(
  provider: string,
  input: T,
): T {
  if (!input.credential.startsWith("brn_oauth_")) return input;
  const prefix = `brn_oauth_${provider}_`;
  if (
    !input.credential.startsWith(prefix) ||
    !/^[-\w]{43}$/.test(input.credential.slice(prefix.length))
  )
    throw Error("Invalid connection");
  const origin = new URL(
    process.env.BRAINO_PLUGIN_GATEWAY_URL?.trim() || "https://plugins.braino.dev",
  );
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw Error("Invalid gateway");
  const fetcher: ConnectorFetcher = (url, init = {}) =>
    input.fetcher(`${origin.origin}/v1/connections/${provider}/request`, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${input.credential}`, "content-type": "application/json" },
      body: JSON.stringify({ url: String(url), method: init.method ?? "GET", body: init.body }),
      ...(init.signal ? { signal: init.signal } : {}),
    });
  proxies.add(fetcher);
  return { ...input, credential: "gateway", fetcher };
}
