import { createHash, randomBytes } from "node:crypto";
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";
import { oauthProvider } from "@braino/ui";
import { redirectDocument } from "react-router";
import { pluginSecretsKey } from "./model-setup.server";
import { brainoPluginGatewayUrl } from "./plugin-gateway-state.server";
import { publicOrigin } from "./public-origin.server";

type Owner = { workspaceId: string; userId: string };
type Target = { id: string; back: string } & (
  | { kind: "native"; collectionId?: string }
  | { kind: "collection"; collectionId: string }
  | { kind: "extension"; installationId: string }
  | { kind: "email" }
);
type Pending = {
  owner: Owner;
  target: Target;
  config: Record<string, string>;
  provider: string;
  state: string;
  verifier: string;
  origin: string;
  expires: number;
};
const cookie = "__Host-braino_connection";
const attributes = "Path=/; HttpOnly; Secure; SameSite=Lax";
const random = () => randomBytes(32).toString("base64url");
const gateway = () => `${brainoPluginGatewayUrl()}/v1/connections`;
let cached: { key: string; expires: number; providers: Promise<string[]> } | undefined;

// Only ask about capabilities. Credentials and registration details never
// enter loader data. Self-hosted servers can opt in with a registered origin.
export async function enabledProviders(origin: string): Promise<string[]> {
  if (
    !pluginSecretsKey() ||
    !origin.startsWith("https://") ||
    (!origin.endsWith(".braino.space") && !process.env.BRAINO_PLUGIN_GATEWAY_URL?.trim())
  )
    return [];
  try {
    const key = `${gateway()}?${new URLSearchParams({ origin })}`;
    if (cached?.key === key && cached.expires > Date.now()) return cached.providers;
    const providers = fetch(key, { redirect: "error", signal: AbortSignal.timeout(2000) })
      .then(async (response) => (response.ok ? (await response.json()).providers : []))
      .then((list: unknown) =>
        Array.isArray(list) ? list.filter((x) => typeof x === "string") : [],
      )
      .catch(() => []);
    cached = { key, expires: Date.now() + 60000, providers };
    return await providers;
  } catch {
    return [];
  }
}

export function beginOAuth(request: Request, owner: Owner, form: FormData, target: Target) {
  const origin = publicOrigin(request);
  const key = pluginSecretsKey();
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== origin ||
    !origin.startsWith("https://") ||
    !key
  )
    throw new Response("Invalid origin", { status: 403 });
  // Retain only non-secret settings required to finish this specific connection.
  const config: Record<string, string> = {};
  for (const name of [
    "repository",
    "adr_path",
    "site",
    "space",
    "project",
    "team",
    "provider",
    "model",
    "sender",
    "verification_recipient",
  ]) {
    const value = form.get(target.kind === "email" ? name : `config:${name}`);
    if (typeof value === "string" && value.trim()) config[name] = value.trim();
  }
  const provider = oauthProvider(target.id, config.provider);
  if (!provider || provider !== form.get("oauth"))
    throw new Response("Invalid connection", { status: 400 });
  const pending: Pending = {
    owner: { userId: owner.userId, workspaceId: owner.workspaceId },
    target,
    config,
    provider,
    origin,
    state: random(),
    verifier: random(),
    expires: Date.now() + 600000,
  };
  const sealed = sealIntegrationSecret(JSON.stringify(pending), key);
  if (sealed.length > 3700) throw new Response("Settings too large", { status: 413 });
  const q = new URLSearchParams({
    state: pending.state,
    origin,
    challenge: createHash("sha256").update(pending.verifier).digest("base64url"),
  });
  return redirectDocument(`${gateway()}/${provider}/start?${q}`, {
    status: 303,
    headers: {
      "set-cookie": `${cookie}=${sealed}; ${attributes}; Max-Age=600`,
      "cache-control": "no-store",
      "referrer-policy": "origin",
    },
  });
}

export function pendingOAuth(request: Request, owner: Owner, key: string): Pending {
  try {
    const sealed = request.headers
      .get("cookie")
      ?.split(/; */)
      .find((c) => c.startsWith(`${cookie}=`))
      ?.slice(cookie.length + 1);
    if (!sealed) throw Error();
    const p: Pending = JSON.parse(openIntegrationSecret(sealed, key));
    const url = new URL(request.url);
    if (
      p.expires <= Date.now() ||
      p.origin !== publicOrigin(request) ||
      p.state !== url.searchParams.get("state") ||
      p.owner.userId !== owner.userId ||
      p.owner.workspaceId !== owner.workspaceId ||
      !p.target.back.startsWith("/") ||
      new URL(p.target.back, p.origin).origin !== p.origin
    )
      throw Error();
    return p;
  } catch {
    throw new Response("Invalid or expired authorization", { status: 400 });
  }
}

export function returnToSetup(p: Pending, failed = false) {
  const path = new URL(p.target.back, p.origin);
  if (failed) path.searchParams.set("authorization", "failed");
  return redirectDocument(path.pathname + path.search + path.hash, {
    status: 303,
    headers: {
      "set-cookie": `${cookie}=; ${attributes}; Max-Age=0`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function redeem(p: Pending, code: string) {
  const res = await fetch(`${gateway()}/exchange`, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: p.provider,
      code,
      verifier: p.verifier,
      ...(p.provider === "github_source"
        ? { resource: { repository: p.config.repository, adr_path: p.config.adr_path } }
        : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Error("Exchange failed");
  const { provider, grant } = await res.json();
  const prefix = `brn_oauth_${p.provider}_`;
  if (
    provider !== p.provider ||
    typeof grant !== "string" ||
    !grant.startsWith(prefix) ||
    !/^[-\w]{43}$/.test(grant.slice(prefix.length))
  )
    throw Error("Invalid grant");
  return grant as string;
}
