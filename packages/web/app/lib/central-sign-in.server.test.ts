import { type KeyObject, createHash, generateKeyPairSync, sign } from "node:crypto";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { loader as home } from "../routes/_index";
import { action as setup } from "../routes/sign-in.braino";
import { loader as callback } from "../routes/sign-in.braino.callback";
import {
  type CentralClient,
  CentralSignInFailure,
  beginCentralSignIn,
  discover,
  finishCentralSignIn,
  forgetCentralServices,
  issuerOrigin,
  readPending,
  registerWithCentralService,
  registrationIssuer,
  verifyStatement,
} from "./central-sign-in.server";
import { createPassCookie, readPass } from "./session.server";

it("registers new clients on braino.xyz and keeps explicit issuers", () => {
  expect(registrationIssuer({})).toBe("https://accounts.braino.xyz");
  expect(registrationIssuer({ BRAINO_ACCOUNTS_ISSUER: "https://accounts.braino.dev" })).toBe(
    "https://accounts.braino.dev",
  );
});

const ISSUER = "https://accounts.braino.test";
const CLIENT: CentralClient = {
  issuer: ISSUER,
  clientId: "client_acme",
  clientSecret: "secret-of-acme",
  source: "environment",
};
const NONCE = "nonce-of-this-sign-in";

const service = generateKeyPairSync("ec", { namedCurve: "P-256" });
const stranger = generateKeyPairSync("ec", { namedCurve: "P-256" });

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function statement(
  claims: Record<string, unknown> = {},
  { key = service.privateKey, header = {} }: { key?: KeyObject; header?: object } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "ES256", kid: "key-1", typ: "JWT", ...header });
  const body = b64({
    iss: ISSUER,
    aud: CLIENT.clientId,
    sub: "acc_1",
    iat: now,
    exp: now + 300,
    nonce: NONCE,
    email: "Ada@Else.test",
    email_verified: true,
    name: "Ada Lovelace",
    amr: ["pwd", "otp", "mfa"],
    ...claims,
  });
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${head}.${body}.${signature}`;
}

let discoveryDocument: Record<string, unknown>;
let tokenAnswer: { status: number; body: unknown };
let tokenRequests: { authorization: string | null; body: URLSearchParams }[];
let registrations: unknown[];

beforeEach(() => {
  process.env.DOCO_ENCRYPTION_KEY = "test-encryption-key-of-32-characters!!";
  process.env.BRAINO_PUBLIC_HOST = "https://acme.braino.test";
  forgetCentralServices();
  discoveryDocument = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    jwks_uri: `${ISSUER}/jwks.json`,
    registration_endpoint: `${ISSUER}/register`,
  };
  tokenAnswer = { status: 200, body: { id_token: statement() } };
  tokenRequests = [];
  registrations = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url === `${ISSUER}/.well-known/openid-configuration`) return json(discoveryDocument);
    if (url === `${ISSUER}/jwks.json`) {
      return json({ keys: [{ ...service.publicKey.export({ format: "jwk" }), kid: "key-1" }] });
    }
    if (url === `${ISSUER}/token`) {
      tokenRequests.push({
        authorization: new Headers(init?.headers).get("authorization"),
        body: new URLSearchParams(String(init?.body)),
      });
      return json(tokenAnswer.body, tokenAnswer.status);
    }
    if (url === `${ISSUER}/register`) {
      registrations.push(JSON.parse(String(init?.body)));
      return json({ client_id: "client_new", client_secret: "secret_new" }, 201);
    }
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function failure(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof CentralSignInFailure) return error.code;
    throw error;
  }
  return "accepted";
}

describe("the accounts service's signed statement", () => {
  it("says who signed in when every check passes", async () => {
    expect(await verifyStatement(statement(), CLIENT, NONCE)).toEqual({
      issuer: ISSUER,
      subject: "acc_1",
      email: "ada@else.test",
      name: "Ada Lovelace",
    });
  });

  it("is refused when another key signed it", async () => {
    expect(
      await failure(verifyStatement(statement({}, { key: stranger.privateKey }), CLIENT, NONCE)),
    ).toBe("untrusted");
  });

  it("is refused when it was changed after signing", async () => {
    const [head, , signature] = statement().split(".");
    const forged = `${head}.${b64({ iss: ISSUER, aud: CLIENT.clientId, sub: "acc_owner", exp: 9e9, nonce: NONCE, email: "owner@acme.test", email_verified: true, amr: ["mfa"] })}.${signature}`;
    expect(await failure(verifyStatement(forged, CLIENT, NONCE))).toBe("untrusted");
  });

  it("is refused when it names its own algorithm", async () => {
    for (const alg of ["none", "HS256", "RS256"]) {
      expect(
        await failure(verifyStatement(statement({}, { header: { alg } }), CLIENT, NONCE)),
      ).toBe("untrusted");
    }
    const [head, body] = statement({}, { header: { alg: "none" } }).split(".");
    expect(await failure(verifyStatement(`${head}.${body}.`, CLIENT, NONCE))).toBe("untrusted");
  });

  it("is refused when it was made for another Braino", async () => {
    expect(await failure(verifyStatement(statement({ aud: "client_other" }), CLIENT, NONCE))).toBe(
      "untrusted",
    );
    // Made for this one and another is still made for another.
    expect(
      await failure(
        verifyStatement(statement({ aud: [CLIENT.clientId, "client_other"] }), CLIENT, NONCE),
      ),
    ).toBe("untrusted");
  });

  it("is refused when another service issued it", async () => {
    expect(
      await failure(verifyStatement(statement({ iss: "https://evil.test" }), CLIENT, NONCE)),
    ).toBe("untrusted");
  });

  it("is refused when it answers another sign-in", async () => {
    expect(await failure(verifyStatement(statement({ nonce: "another" }), CLIENT, NONCE))).toBe(
      "untrusted",
    );
    expect(await failure(verifyStatement(statement({ nonce: undefined }), CLIENT, NONCE))).toBe(
      "untrusted",
    );
  });

  it("is refused once it expired", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect(await failure(verifyStatement(statement({ exp: past }), CLIENT, NONCE))).toBe("expired");
    expect(await failure(verifyStatement(statement({ exp: undefined }), CLIENT, NONCE))).toBe(
      "expired",
    );
  });

  it("only accepts verified email and password on managed clients, offering a passkey on return", async () => {
    try {
      for (const method of ["email_signup", "email_otp"]) {
        const amr = ["pwd", method];
        vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "0");
        expect(await failure(verifyStatement(statement({ amr }), CLIENT, NONCE))).toBe(
          "no_second_factor",
        );
        vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
        expect(
          await failure(
            verifyStatement(statement({ amr }), { ...CLIENT, source: "registration" }, NONCE),
          ),
        ).toBe("no_second_factor");
        expect(await failure(verifyStatement(statement({ amr: [method] }), CLIENT, NONCE))).toBe(
          "no_second_factor",
        );
        expect(
          await failure(verifyStatement(statement({ amr, email_verified: false }), CLIENT, NONCE)),
        ).toBe("email_unverified");
        const account = await verifyStatement(statement({ amr }), CLIENT, NONCE);
        expect(account.emailProof).toBe(method);
      }
      expect((await verifyStatement(statement(), CLIENT, NONCE)).emailProof).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is refused unless a second factor was used at that sign-in", async () => {
    for (const amr of [["pwd"], [], undefined, "mfa", ["pwd", "hwk"]]) {
      expect(await failure(verifyStatement(statement({ amr }), CLIENT, NONCE))).toBe(
        "no_second_factor",
      );
    }
  });

  it("is refused unless the email is verified", async () => {
    for (const claims of [
      { email_verified: false },
      { email_verified: "true" },
      { email_verified: undefined },
      { email: undefined },
    ]) {
      expect(await failure(verifyStatement(statement(claims), CLIENT, NONCE))).toBe(
        "email_unverified",
      );
    }
  });

  it("is refused when it names no account", async () => {
    expect(await failure(verifyStatement(statement({ sub: "" }), CLIENT, NONCE))).toBe("untrusted");
  });
});

describe("what the accounts service says about itself", () => {
  it("is refused when it is another service's, or points off the service", async () => {
    discoveryDocument.issuer = "https://evil.test";
    expect(await failure(discover(ISSUER))).toBe("untrusted");
    forgetCentralServices();
    discoveryDocument.issuer = ISSUER;
    discoveryDocument.token_endpoint = "https://evil.test/token";
    expect(await failure(discover(ISSUER))).toBe("untrusted");
    forgetCentralServices();
    discoveryDocument.token_endpoint = `${ISSUER}/token`;
    discoveryDocument.jwks_uri = "https://evil.test/jwks.json";
    expect(await failure(discover(ISSUER))).toBe("untrusted");
  });

  it("must be https, or this machine in development, and an origin alone", () => {
    expect(issuerOrigin("https://accounts.braino.dev/")).toBe("https://accounts.braino.dev");
    expect(issuerOrigin("http://localhost:4000")).toBe("http://localhost:4000");
    expect(() => issuerOrigin("http://accounts.braino.dev")).toThrow();
    expect(() => issuerOrigin("https://accounts.braino.dev/path")).toThrow();
    expect(() => issuerOrigin("https://user:pass@accounts.braino.dev")).toThrow();
    expect(() => issuerOrigin("javascript:alert(1)")).toThrow();
  });
});

describe("a sign-in, out and back", () => {
  async function begun(intent: { next: string; invitation?: string } = { next: "/times" }) {
    const start = await beginCentralSignIn(
      new Request("https://acme.braino.test/"),
      CLIENT,
      intent,
    );
    expect(new URL(start.location).searchParams.get("braino_email")).toBe(
      process.env.BRAINO_MANAGED_PROVIDERS === "1" ? "1" : null,
    );
    const cookie = start.cookie.split(";")[0] ?? "";
    const pending = readPending(new Request("https://acme.braino.test/", { headers: { cookie } }));
    if (!pending) throw new Error("no pending sign-in");
    return { location: new URL(start.location), cookie, pending };
  }

  function back(cookie: string, query: Record<string, string>) {
    return new Request(
      `https://acme.braino.test/sign-in/braino/callback?${new URLSearchParams(query)}`,
      { headers: { cookie } },
    );
  }

  it.each([
    ["pwd", "otp", "mfa"],
    ["pwd", "email_signup"],
  ])("takes the Console setup link to onboarding with %s / %s", async (...amr) => {
    const db = await freshDb();
    const restore = installTestDatabaseClient(db);
    const token = "a".repeat(64);
    const origin = "https://acme.braino.test";
    vi.stubEnv("BRAINO_MANAGED_PROVIDERS", "1");
    vi.stubEnv("BRAINO_SETUP_TOKEN", token);
    vi.stubEnv("BRAINO_ACCOUNTS_CLIENT_ID", CLIENT.clientId);
    vi.stubEnv("BRAINO_ACCOUNTS_CLIENT_SECRET", CLIENT.clientSecret);
    vi.stubEnv("BRAINO_ACCOUNTS_ISSUER", ISSUER);
    try {
      const start = (setup_token: string) =>
        setup({
          request: new Request(`${origin}/sign-in/braino`, {
            method: "POST",
            body: new URLSearchParams({
              setup_token,
              workspace_name: "Acme",
              workspace_handle: "acme",
              owner_name: "Ignored",
              owner_email: "ignored@example.org",
            }),
          }),
        });
      const invalid = await start("wrong");
      expect(invalid.headers.get("location")).toContain("failed=setup-token");
      expect(invalid.headers.has("set-cookie")).toBe(false);
      const redirect = await start(token);
      const location = redirect.headers.get("location") ?? "";
      expect(location).toMatch(/^https:\/\/accounts\.braino\.test\/authorize\?/);
      expect(location).not.toContain(token);
      expect(new URL(location).searchParams.get("braino_email")).toBe("1");
      const cookie = redirect.headers.get("set-cookie")?.split(";")[0] ?? "";
      const { searchParams } = new URL(location);
      tokenAnswer.body = {
        id_token: statement({
          nonce: searchParams.get("nonce"),
          amr,
          email: "Ada.Lovelace+Team@Else.test",
        }),
      };
      const answer = await callback({
        request: back(cookie, { code: "the-code", state: searchParams.get("state") ?? "" }),
      });
      if (!(answer instanceof Response)) throw Error("Expected a signed-in redirect");
      const session = answer.headers
        .getSetCookie()
        .find((value) => value.startsWith("braino_session="))
        ?.split(";")[0];
      expect(session).toBeTruthy();
      const request = new Request(origin, { headers: { cookie: session ?? "" } });
      expect(readPass(request, "session")).toMatchObject({ via: "braino" });
      const landing = await home({ request }).catch((e) => e);
      expect(landing.headers.get("location")).toBe("/onboarding");
      const { rows } = await db.query(
        "SELECT u.email, u.name, u.username, u.password_hash, e.subject FROM users u JOIN external_identities e ON u.id=e.user_id",
      );
      expect(rows).toEqual([
        {
          email: "ada.lovelace+team@else.test",
          name: "Ada Lovelace",
          username: "ada-lovelace-team",
          password_hash: null,
          subject: "acc_1",
        },
      ]);
      expect((await start(token)).headers.get("location")).toBe("/");
      expect(readPass(request, "session")?.offerPasskey).toBeUndefined();
      // A later login keeps the user's destination. The signed session
      // carries the offer only after an emailed sign-in code.
      const returning = await begun();
      tokenAnswer.body = {
        id_token: statement({
          nonce: returning.pending.nonce,
          amr: amr.includes("email_signup") ? ["pwd", "email_otp"] : amr,
          email: "Ada.Lovelace+Team@Else.test",
        }),
      };
      const result = await callback({
        request: back(returning.cookie, { code: "return-code", state: returning.pending.state }),
      });
      if (!(result instanceof Response)) throw Error("Expected returning sign-in");
      expect(result.headers.get("location")).toBe("/times");
      const cookies = result.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; ");
      const again = readPass(new Request(origin, { headers: { cookie: cookies } }), "session");
      expect(Boolean(again?.offerPasskey)).toBe(amr.includes("email_signup"));
    } finally {
      restore();
      vi.unstubAllEnvs();
    }
  });

  it("sends the person to the service with a challenge only this server can answer", async () => {
    const { location, pending, cookie } = await begun({ next: "/times", invitation: "tok" });
    expect(`${location.origin}${location.pathname}`).toBe(`${ISSUER}/authorize`);
    const sent = location.searchParams;
    expect(sent.get("response_type")).toBe("code");
    expect(sent.get("client_id")).toBe(CLIENT.clientId);
    expect(sent.get("redirect_uri")).toBe("https://acme.braino.test/sign-in/braino/callback");
    expect(sent.get("scope")).toBe("openid email profile");
    expect(sent.get("code_challenge_method")).toBe("S256");
    expect(sent.get("code_challenge")).toBe(
      createHash("sha256").update(pending.verifier).digest("base64url"),
    );
    expect(sent.get("state")).toBe(pending.state);
    expect(sent.get("nonce")).toBe(pending.nonce);
    expect(pending).toMatchObject({ next: "/times", invitation: "tok" });
    // The verifier, the invitation and the secret never ride in the address or in clear in the cookie.
    for (const secret of [pending.verifier, "tok", CLIENT.clientSecret]) {
      expect(location.toString()).not.toContain(secret);
      expect(cookie).not.toContain(secret);
    }
  });

  it("trades the code for the statement and says who signed in", async () => {
    const { cookie, pending } = await begun();
    tokenAnswer.body = { id_token: statement({ nonce: pending.nonce }) };
    const finished = await finishCentralSignIn(
      back(cookie, { code: "the-code", state: pending.state }),
      CLIENT,
    );
    expect(finished.identity.subject).toBe("acc_1");
    expect(finished.pending.next).toBe("/times");
    expect(tokenRequests).toHaveLength(1);
    const sent = tokenRequests[0];
    expect(sent?.authorization).toBe(
      `Basic ${Buffer.from(`${CLIENT.clientId}:${CLIENT.clientSecret}`).toString("base64")}`,
    );
    expect(Object.fromEntries(sent?.body ?? [])).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "https://acme.braino.test/sign-in/braino/callback",
      code_verifier: pending.verifier,
    });
  });

  it("refuses an answer to a sign-in this browser didn't begin, before spending the code", async () => {
    const { cookie } = await begun();
    expect(
      await failure(finishCentralSignIn(back(cookie, { code: "c", state: "another" }), CLIENT)),
    ).toBe("untrusted");
    expect(await failure(finishCentralSignIn(back("", { code: "c", state: "s" }), CLIENT))).toBe(
      "expired",
    );
    expect(
      await failure(
        finishCentralSignIn(back("braino_central=forged", { code: "c", state: "s" }), CLIENT),
      ),
    ).toBe("expired");
    expect(tokenRequests).toHaveLength(0);
  });

  it("refuses an answer that names another service, before spending the code", async () => {
    const { cookie, pending } = await begun();
    expect(
      await failure(
        finishCentralSignIn(
          back(cookie, { code: "c", state: pending.state, iss: "https://evil.test" }),
          CLIENT,
        ),
      ),
    ).toBe("untrusted");
    expect(tokenRequests).toHaveLength(0);
  });

  it("refuses a statement that answers another sign-in's nonce", async () => {
    const { cookie, pending } = await begun();
    tokenAnswer.body = { id_token: statement({ nonce: "replayed" }) };
    expect(
      await failure(finishCentralSignIn(back(cookie, { code: "c", state: pending.state }), CLIENT)),
    ).toBe("untrusted");
  });

  it("says so when the person gave up, or the service refused the code", async () => {
    const { cookie, pending } = await begun();
    expect(
      await failure(
        finishCentralSignIn(back(cookie, { error: "access_denied", state: pending.state }), CLIENT),
      ),
    ).toBe("cancelled");
    tokenAnswer = { status: 400, body: { error: "invalid_grant" } };
    expect(
      await failure(
        finishCentralSignIn(back(cookie, { code: "used", state: pending.state }), CLIENT),
      ),
    ).toBe("expired");
  });
});

describe("registering a self-hosted Braino", () => {
  it("names this Braino and its one return address", async () => {
    process.env.BRAINO_ACCOUNTS_ISSUER = ISSUER;
    try {
      const made = await registerWithCentralService(
        new Request("https://acme.braino.test/"),
        "Acme",
      );
      expect(made).toEqual({ issuer: ISSUER, clientId: "client_new", clientSecret: "secret_new" });
      expect(registrations).toEqual([
        {
          client_name: "Acme",
          redirect_uris: ["https://acme.braino.test/sign-in/braino/callback"],
        },
      ]);
    } finally {
      process.env.BRAINO_ACCOUNTS_ISSUER = undefined;
      // biome-ignore lint/performance/noDelete: an env var set to undefined reads as "undefined".
      delete process.env.BRAINO_ACCOUNTS_ISSUER;
    }
  });

  it("refuses from an address that isn't https", async () => {
    process.env.BRAINO_PUBLIC_HOST = "http://braino.internal";
    expect(
      await failure(
        registerWithCentralService(new Request("http://braino.internal/"), "Acme", {
          BRAINO_ACCOUNTS_ISSUER: ISSUER,
        }),
      ),
    ).toBe("unavailable");
    expect(registrations).toEqual([]);
  });
});

describe("a session begun with Log in with Braino", () => {
  const identity = { userId: "user_1", stamp: "stamp-1" };

  function carried(kind: "session" | "device" | "password", setCookie: string) {
    const cookie = setCookie.split(";")[0] ?? "";
    return readPass(new Request("https://acme.braino.test/", { headers: { cookie } }), kind);
  }

  it("keeps the passkey offer on a returning central session only", () => {
    const returning = { ...identity, via: "braino" as const, offerPasskey: true };
    expect(carried("session", createPassCookie("session", returning))).toEqual(returning);
    expect(
      carried("session", createPassCookie("session", { ...identity, offerPasskey: true })),
    ).toEqual(identity);
    expect(carried("device", createPassCookie("device", returning))).toEqual(identity);
  });

  it("says so, and no other pass does", () => {
    expect(carried("session", createPassCookie("session", { ...identity, via: "braino" }))).toEqual(
      {
        ...identity,
        via: "braino",
      },
    );
    expect(carried("session", createPassCookie("session", identity))).toEqual(identity);
    expect(carried("device", createPassCookie("device", { ...identity, via: "braino" }))).toEqual(
      identity,
    );
  });

  it("can't be claimed by editing the cookie", () => {
    const [payload, signature] = (createPassCookie("session", identity).split(";")[0] ?? "")
      .replace("braino_session=", "")
      .split(".");
    const edited = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")),
        via: "braino",
      }),
    ).toString("base64url");
    expect(
      readPass(
        new Request("https://acme.braino.test/", {
          headers: { cookie: `braino_session=${edited}.${signature}` },
        }),
        "session",
      ),
    ).toBeNull();
  });
});
