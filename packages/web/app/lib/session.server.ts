import { createHmac, timingSafeEqual } from "node:crypto";

// A person's sign-in rides on signed cookies, passes, each sealing who and
// their account's stamp as it stood when it was set
// (decision_01M64JV7YNX6WXPSS3QRBZBSP7, decision_01M9ZGQHTMAHMRWWKJAF2JNMKE): a pass counts only while the stamp is
// still the account's, so a new password or second factor, or one removed,
// ends every pass made before it.
//
// - session: signs the person in, for 30 days.
// - password: this browser just took their password, and /sign-in/confirm asks
//   for their second factor, for 10 minutes.
// - device: they had Braino remember this browser, so their password alone
//   signs them in on it, for 60 days.
//
// Each pass names its purpose, and none is read as another: a password pass
// copied into the session cookie signs no one in. A session sealed before
// passes named one (they had no purpose) still counts as a session, so nobody
// is signed out by the upgrade (decision_01M644G6E43RGT50NFWW92CM08).
const PASSES = {
  session: { cookie: "braino_session", seconds: 60 * 60 * 24 * 30 },
  password: { cookie: "braino_sign_in", seconds: 60 * 10 },
  device: { cookie: "braino_device", seconds: 60 * 60 * 24 * 60 },
} as const;

export type PassKind = keyof typeof PASSES;

interface SessionEnvironment {
  DOCO_ENCRYPTION_KEY?: string;
  BRAINO_PUBLIC_HOST?: string;
}

interface PassPayload {
  purpose?: PassKind;
  sub: string;
  stamp: string;
  exp: number;
  /** Set on a session the central accounts service vouched for. */
  via?: "braino";
  offerPasskey?: boolean;
}

export interface SessionIdentity {
  userId: string;
  stamp: string;
  /**
   * "braino" when the person signed in with "Log in with Braino": their second
   * factor was checked by the accounts service at that sign-in, so this
   * instance asks for none of its own (decision_01MAB1F8K4R3NJ1BG2QWSSST09).
   * Sealed in the pass with the rest, so only this server can set it.
   */
  via?: "braino";
  offerPasskey?: boolean;
}

function key(env: SessionEnvironment): string {
  const value = env.DOCO_ENCRYPTION_KEY?.trim();
  if (!value || value.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY must contain at least 32 characters.");
  }
  return value;
}

function signature(payload: string, env: SessionEnvironment): string {
  return createHmac("sha256", key(env)).update(payload).digest("base64url");
}

function secure(env: SessionEnvironment): boolean {
  return env.BRAINO_PUBLIC_HOST?.trim().startsWith("https://") ?? false;
}

/** The attributes every cookie this app sets for sign-in carries. */
export function cookieAttributes(env: SessionEnvironment = process.env): string {
  return ["Path=/", "HttpOnly", "SameSite=Lax", ...(secure(env) ? ["Secure"] : [])].join("; ");
}

/** The Set-Cookie value of the `kind` pass for `identity`. */
export function createPassCookie(
  kind: PassKind,
  identity: SessionIdentity,
  env: SessionEnvironment = process.env,
  now = new Date(),
): string {
  const { cookie, seconds } = PASSES[kind];
  const data: PassPayload = {
    purpose: kind,
    sub: identity.userId,
    stamp: identity.stamp,
    exp: Math.floor(now.getTime() / 1000) + seconds,
    // Only a session says how it began: a remembered device or a password
    // step is this instance's own.
    ...(kind === "session" && identity.via === "braino"
      ? { via: "braino" as const, ...(identity.offerPasskey ? { offerPasskey: true } : {}) }
      : {}),
  };
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${cookie}=${payload}.${signature(payload, env)}; ${cookieAttributes(env)}; Max-Age=${seconds}`;
}

export function clearPassCookie(kind: PassKind, env: SessionEnvironment = process.env): string {
  return `${PASSES[kind].cookie}=; ${cookieAttributes(env)}; Max-Age=0`;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [found, ...value] = part.trim().split("=");
    if (found === name) return value.join("=") || null;
  }
  return null;
}

/**
 * The `kind` pass the request carries, or null when it carries none, a forged,
 * tampered or expired one, or one sealed for another purpose. Whether its
 * stamp is still the account's is the caller's to say.
 */
export function readPass(
  request: Request,
  kind: PassKind,
  env: SessionEnvironment = process.env,
  now = new Date(),
): SessionIdentity | null {
  try {
    const value = readCookie(request, PASSES[kind].cookie);
    if (!value) return null;
    const [payload, supplied] = value.split(".");
    if (!payload || !supplied) return null;
    const expected = Buffer.from(signature(payload, env));
    const actual = Buffer.from(supplied);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as PassPayload;
    // Sessions from before passes named their purpose have none.
    if ((parsed.purpose ?? "session") !== kind) return null;
    if (!parsed.sub || !parsed.stamp || !Number.isFinite(parsed.exp)) return null;
    if (parsed.exp <= Math.floor(now.getTime() / 1000)) return null;
    return {
      userId: parsed.sub,
      stamp: parsed.stamp,
      ...(kind === "session" && parsed.via === "braino"
        ? {
            via: "braino" as const,
            ...(parsed.offerPasskey === true ? { offerPasskey: true } : {}),
          }
        : {}),
    };
  } catch {
    return null;
  }
}

export function createSessionCookie(
  identity: SessionIdentity,
  env: SessionEnvironment = process.env,
  now = new Date(),
): string {
  return createPassCookie("session", identity, env, now);
}

export function clearSessionCookie(env: SessionEnvironment = process.env): string {
  return clearPassCookie("session", env);
}

export function readSessionIdentity(
  request: Request,
  env: SessionEnvironment = process.env,
  now = new Date(),
): SessionIdentity | null {
  return readPass(request, "session", env, now);
}
