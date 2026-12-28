// "Log in with Braino" (decision_01MACH9393GCHD1CE7MZ29QTPZ): this instance as
// a client of the central accounts service, over OpenID Connect, the way a
// site is a client of "Sign in with Google".
//
// The person is sent to the service, signs in there with both steps, and comes
// back with a one-use code. This server trades the code for a signed statement
// of who they are and checks it was signed by the service, made for this
// instance alone, for this very sign-in, with a verified email and the
// required authentication methods. Only then does the instance apply its own rules for who gets in
// (@braino/host central-sign-in, decision_01MAC2EM1BEMA53057E774418H).
//
// Nothing is shared between instances: each keeps its own session
// (decision_01MACFBGP98TJPPMZ0MA88H7SR). Agents and the CLI are untouched;
// this instance stays their OAuth server.
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { withClient } from "@braino/db";
import {
  type CentralSignInSettings,
  getCentralSignInSettings,
  getSingleWorkspaceState,
} from "@braino/host";
import { providersManaged } from "@braino/host/marketplace";
import { publicOrigin } from "./public-origin.server";
import { decryptSecret, openToken, sealToken } from "./secret-box.server";
import { cookieAttributes, readCookie } from "./session.server";

/** Where the accounts service lives unless the deployment names another. */
export const DEFAULT_ISSUER = "https://accounts.braino.dev";
export const CALLBACK_PATH = "/sign-in/braino/callback";

const STATE_COOKIE = "braino_central";
const STATE_SECONDS = 60 * 10;
const FETCH_TIMEOUT_MS = 10_000;
const CACHE_MS = 10 * 60 * 1000;
/** How far this server's clock and the service's may disagree. */
const CLOCK_SKEW_SECONDS = 60;

interface CentralEnvironment {
  BRAINO_ACCOUNTS_ISSUER?: string;
  BRAINO_ACCOUNTS_CLIENT_ID?: string;
  BRAINO_ACCOUNTS_CLIENT_SECRET?: string;
}

export interface CentralClient {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Named by the deployment's environment (a Braino made in the Console), or
   *  registered by the owner from this instance (a self-hosted one). */
  source: "environment" | "registration";
}

function managedEmail(client: Pick<CentralClient, "source">) {
  return client.source === "environment" && providersManaged();
}

/** Why a sign-in through the service didn't finish, for the page that says so. */
export type CentralFailure =
  | "unavailable"
  | "cancelled"
  | "expired"
  | "untrusted"
  | "no_second_factor"
  | "email_unverified";

export class CentralSignInFailure extends Error {
  constructor(
    readonly code: CentralFailure,
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "CentralSignInFailure";
  }
}

/**
 * An accounts service's address as an origin: https, or http on this machine
 * for development. Throws for anything else, so a statement is never fetched
 * or trusted over a connection anyone could rewrite.
 */
export function issuerOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("The accounts service's address is not a URL.");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("The accounts service's address must be https.");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("The accounts service's address must be an origin, with no path.");
  }
  return url.origin;
}

/** The issuer a self-hosted instance registers with. */
export function registrationIssuer(env: CentralEnvironment = process.env): string {
  return issuerOrigin(env.BRAINO_ACCOUNTS_ISSUER?.trim() || DEFAULT_ISSUER);
}

function environmentClient(env: CentralEnvironment): CentralClient | null {
  const clientId = env.BRAINO_ACCOUNTS_CLIENT_ID?.trim();
  const clientSecret = env.BRAINO_ACCOUNTS_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { issuer: registrationIssuer(env), clientId, clientSecret, source: "environment" };
}

export interface CentralSignIn {
  /** What this instance signs in with, or null when it has nothing to. */
  client: CentralClient | null;
  /** The owner's switch. */
  enabled: boolean;
  /** Whether the button shows: a client, and the switch on. */
  offered: boolean;
  emailEndings: string[];
}

function resolve(settings: CentralSignInSettings | null, env: CentralEnvironment): CentralSignIn {
  let client = environmentClient(env);
  if (!client && settings?.registration) {
    client = {
      issuer: issuerOrigin(settings.registration.issuer),
      clientId: settings.registration.clientId,
      clientSecret: decryptSecret(settings.registration.sealedClientSecret),
      source: "registration",
    };
  }
  const enabled = settings?.enabled ?? true;
  return {
    client,
    enabled,
    offered: Boolean(client) && enabled,
    emailEndings: settings?.emailEndings ?? [],
  };
}

/** This instance's "Log in with Braino", as it stands. Before setup there is
 *  no workspace to hold settings, and only the environment's client counts. */
export async function centralSignIn(env: CentralEnvironment = process.env): Promise<CentralSignIn> {
  const settings = await withClient(async (client) => {
    const state = await getSingleWorkspaceState(client);
    return state.initialized ? getCentralSignInSettings(client, state.workspace.id) : null;
  });
  return resolve(settings, env);
}

interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  registration_endpoint?: string;
}

interface Jwk {
  kid?: string;
  kty?: string;
  crv?: string;
  alg?: string;
  use?: string;
  x?: string;
  y?: string;
}

const discoveries = new Map<string, { at: number; value: Discovery }>();
const keySets = new Map<string, { at: number; keys: Jwk[] }>();

/** Forget what was fetched from every accounts service. For tests. */
export function forgetCentralServices(): void {
  discoveries.clear();
  keySets.clear();
}

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: "application/json", ...init?.headers },
    });
  } catch {
    throw new CentralSignInFailure("unavailable", "the accounts service did not answer");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || body === null || typeof body !== "object") {
    throw new CentralSignInFailure(
      "unavailable",
      `the accounts service answered ${response.status}`,
    );
  }
  return body;
}

/** One of the service's own addresses: on its origin, never somewhere a
 *  tampered discovery document points. */
function ownEndpoint(issuer: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new CentralSignInFailure("untrusted", "the discovery document is incomplete");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CentralSignInFailure("untrusted", "the discovery document names a bad address");
  }
  if (url.origin !== issuer) {
    throw new CentralSignInFailure("untrusted", "the discovery document points off the service");
  }
  return url.toString();
}

export async function discover(issuer: string, now = Date.now()): Promise<Discovery> {
  const cached = discoveries.get(issuer);
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  const document = (await fetchJson(`${issuer}/.well-known/openid-configuration`)) as Record<
    string,
    unknown
  >;
  if (document.issuer !== issuer) {
    throw new CentralSignInFailure("untrusted", "the discovery document is another service's");
  }
  const value: Discovery = {
    authorization_endpoint: ownEndpoint(issuer, document.authorization_endpoint),
    token_endpoint: ownEndpoint(issuer, document.token_endpoint),
    jwks_uri: ownEndpoint(issuer, document.jwks_uri),
    ...(document.registration_endpoint
      ? { registration_endpoint: ownEndpoint(issuer, document.registration_endpoint) }
      : {}),
  };
  discoveries.set(issuer, { at: now, value });
  return value;
}

async function signingKeys(jwksUri: string, fresh: boolean, now = Date.now()): Promise<Jwk[]> {
  const cached = keySets.get(jwksUri);
  if (!fresh && cached && now - cached.at < CACHE_MS) return cached.keys;
  const document = (await fetchJson(jwksUri)) as { keys?: unknown };
  const keys = Array.isArray(document.keys) ? (document.keys as Jwk[]) : [];
  keySets.set(jwksUri, { at: now, keys });
  return keys;
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

/** What rides with the browser while the person is at the service, sealed so
 *  only this server reads or makes it. */
export interface PendingCentralSignIn {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  /** The invitation link they started from. */
  invitation?: string;
  /** The workspace to create, when this is the owner's first sign-in: the
   *  setup token was checked before they left. */
  setup?: {
    workspaceName: string;
    workspaceHandle: string;
    ownerUsername: string;
    audience?: "personal" | "team";
  };
}

export function pendingCookie(pending: PendingCentralSignIn): string {
  return `${STATE_COOKIE}=${sealToken(pending, STATE_SECONDS * 1000)}; ${cookieAttributes()}; Max-Age=${STATE_SECONDS}`;
}

export function clearPendingCookie(): string {
  return `${STATE_COOKIE}=; ${cookieAttributes()}; Max-Age=0`;
}

export function readPending(request: Request): PendingCentralSignIn | null {
  const value = readCookie(request, STATE_COOKIE);
  const opened = value ? openToken(value) : null;
  if (!opened || typeof opened !== "object") return null;
  const pending = opened as Partial<PendingCentralSignIn>;
  return typeof pending.state === "string" &&
    typeof pending.nonce === "string" &&
    typeof pending.verifier === "string" &&
    typeof pending.next === "string"
    ? (pending as PendingCentralSignIn)
    : null;
}

export function callbackUrl(request: Request): string {
  return `${publicOrigin(request)}${CALLBACK_PATH}`;
}

/**
 * Start a sign-in: where to send the browser, and the cookie that must come
 * back with it. The code the service returns only works with `verifier`, which
 * never leaves this server and the sealed cookie (PKCE).
 */
export async function beginCentralSignIn(
  request: Request,
  client: CentralClient,
  intent: Pick<PendingCentralSignIn, "next" | "invitation" | "setup">,
): Promise<{ location: string; cookie: string }> {
  const discovery = await discover(client.issuer);
  const pending: PendingCentralSignIn = {
    state: base64url(randomBytes(24)),
    nonce: base64url(randomBytes(24)),
    verifier: base64url(randomBytes(48)),
    ...intent,
  };
  const url = new URL(discovery.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    ...(managedEmail(client) ? { braino_email: "1" } : {}),
    client_id: client.clientId,
    redirect_uri: callbackUrl(request),
    scope: "openid email profile",
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: base64url(createHash("sha256").update(pending.verifier).digest()),
    code_challenge_method: "S256",
  }).toString();
  return { location: url.toString(), cookie: pendingCookie(pending) };
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface CentralIdentity {
  emailProof?: "email_signup" | "email_otp";
  issuer: string;
  subject: string;
  email: string;
  name: string;
}

function segment(value: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value ?? "", "base64url").toString("utf8"));
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
  } catch {
    // Falls through.
  }
  throw new CentralSignInFailure("untrusted", "the statement is not readable");
}

/**
 * Who the service's signed statement (an ID token) says signed in, once every
 * check passes: signed with one of the service's published ES256 keys; issued
 * by this service, for this client and no other; not expired; answering this
 * sign-in's nonce; with a verified email; and with a second factor used at
 * that sign-in. Throws a `CentralSignInFailure` otherwise.
 */
export async function verifyStatement(
  token: string,
  client: Pick<CentralClient, "issuer" | "clientId" | "source">,
  nonce: string,
  now = Date.now(),
): Promise<CentralIdentity> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new CentralSignInFailure("untrusted", "the statement is malformed");
  const [head, body, signature] = parts as [string, string, string];
  const header = segment(head);
  // One algorithm, named here and never taken from the statement's say-so.
  if (header.alg !== "ES256" || typeof header.kid !== "string") {
    throw new CentralSignInFailure("untrusted", "the statement is signed another way");
  }
  const discovery = await discover(client.issuer, now);
  const matching = (keys: Jwk[]) =>
    keys.find((key) => key.kid === header.kid && key.kty === "EC" && key.crv === "P-256");
  // A key the service started signing with since the last fetch.
  const jwk =
    matching(await signingKeys(discovery.jwks_uri, false, now)) ??
    matching(await signingKeys(discovery.jwks_uri, true, now));
  if (!jwk) throw new CentralSignInFailure("untrusted", "the statement's key is not the service's");
  let valid = false;
  try {
    valid = verify(
      "sha256",
      Buffer.from(`${head}.${body}`),
      {
        key: createPublicKey({
          key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
          format: "jwk",
        }),
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(signature, "base64url"),
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new CentralSignInFailure("untrusted", "the statement's signature is wrong");

  const claims = segment(body);
  const seconds = Math.floor(now / 1000);
  if (claims.iss !== client.issuer) {
    throw new CentralSignInFailure("untrusted", "the statement is another service's");
  }
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (audience.length !== 1 || audience[0] !== client.clientId) {
    throw new CentralSignInFailure("untrusted", "the statement was made for another Braino");
  }
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS <= seconds) {
    throw new CentralSignInFailure("expired", "the statement expired");
  }
  if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_SECONDS > seconds) {
    throw new CentralSignInFailure("untrusted", "the statement is from the future");
  }
  if (typeof claims.nonce !== "string" || !sameText(claims.nonce, nonce)) {
    throw new CentralSignInFailure("untrusted", "the statement answers another sign-in");
  }
  if (typeof claims.sub !== "string" || !claims.sub) {
    throw new CentralSignInFailure("untrusted", "the statement names no account");
  }
  // Only the fleet client accepts managed email verification. A verified
  // address by itself says nothing about how this sign-in was completed.
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  const emailProof =
    managedEmail(client) && amr.includes("pwd") && !amr.includes("mfa")
      ? amr.find(
          (method): method is "email_signup" | "email_otp" =>
            method === "email_signup" || method === "email_otp",
        )
      : undefined;
  if (!amr.includes("mfa") && !emailProof) {
    throw new CentralSignInFailure("no_second_factor");
  }
  if (typeof claims.email !== "string" || !claims.email.includes("@")) {
    throw new CentralSignInFailure("email_unverified");
  }
  if (claims.email_verified !== true) throw new CentralSignInFailure("email_unverified");
  return {
    issuer: client.issuer,
    subject: claims.sub,
    ...(emailProof ? { emailProof } : {}),
    email: claims.email.trim().toLowerCase(),
    name: typeof claims.name === "string" ? claims.name.trim() : "",
  };
}

/**
 * Finish a sign-in the service sent back: check the request answers the one
 * this browser began, trade its code for the statement, and verify it.
 * Returns who signed in and what they began it for.
 */
export async function finishCentralSignIn(
  request: Request,
  client: CentralClient,
): Promise<{ identity: CentralIdentity; pending: PendingCentralSignIn }> {
  const url = new URL(request.url);
  const pending = readPending(request);
  if (!pending) throw new CentralSignInFailure("expired", "no sign-in was begun in this browser");
  const state = url.searchParams.get("state") ?? "";
  if (!sameText(state, pending.state)) {
    throw new CentralSignInFailure("untrusted", "the answer is to another sign-in");
  }
  // The service names itself in its answer (RFC 9207), so a code another
  // service issued is never sent to this one.
  const answeredBy = url.searchParams.get("iss");
  if (answeredBy !== null && answeredBy !== client.issuer) {
    throw new CentralSignInFailure("untrusted", "the answer is another service's");
  }
  if (url.searchParams.get("error")) throw new CentralSignInFailure("cancelled");
  const code = url.searchParams.get("code");
  if (!code) throw new CentralSignInFailure("untrusted", "the answer carries no code");

  const discovery = await discover(client.issuer);
  const basic = Buffer.from(
    `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`,
  ).toString("base64");
  let tokens: Record<string, unknown>;
  try {
    tokens = (await fetchJson(discovery.token_endpoint, {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callbackUrl(request),
        code_verifier: pending.verifier,
      }).toString(),
    })) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof CentralSignInFailure && error.code === "unavailable") {
      // A refused code (used, expired, or this instance revoked) reads the
      // same to the person: start again.
      throw new CentralSignInFailure("expired", error.message);
    }
    throw error;
  }
  if (typeof tokens.id_token !== "string") {
    throw new CentralSignInFailure("untrusted", "the service sent no statement");
  }
  const identity = await verifyStatement(tokens.id_token, client, pending.nonce);
  return { identity, pending };
}

/**
 * Register this instance with the accounts service (a self-hosted Braino whose
 * owner turned the option on, decision_01MACFWQPEGE2WBZ2F7KHJ6DGP). The
 * service tells each person, once, which Braino they are signing in to; its
 * staff can revoke the registration.
 */
export async function registerWithCentralService(
  request: Request,
  name: string,
  env: CentralEnvironment = process.env,
): Promise<{ issuer: string; clientId: string; clientSecret: string }> {
  const issuer = registrationIssuer(env);
  const origin = new URL(publicOrigin(request));
  const local = origin.hostname === "localhost" || origin.hostname === "127.0.0.1";
  if (origin.protocol !== "https:" && !local) {
    throw new CentralSignInFailure("unavailable", "this Braino has no https address");
  }
  const discovery = await discover(issuer);
  if (!discovery.registration_endpoint) {
    throw new CentralSignInFailure("unavailable", "the accounts service takes no registrations");
  }
  const registered = (await fetchJson(discovery.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: name, redirect_uris: [callbackUrl(request)] }),
  })) as Record<string, unknown>;
  if (typeof registered.client_id !== "string" || typeof registered.client_secret !== "string") {
    throw new CentralSignInFailure("unavailable", "the accounts service's answer is incomplete");
  }
  return { issuer, clientId: registered.client_id, clientSecret: registered.client_secret };
}
