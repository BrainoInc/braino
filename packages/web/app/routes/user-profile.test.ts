// /users/<username>: each person's profile, ported from Hosted Braino's
// routes/__tests__/user-profile.test.tsx (Alexander, 2026-10-23: "This, of
// course, means having a profile per user."). Anyone signed in opens it and
// sees the person's name; on their own profile a person also changes their
// name, username, email and password, adds and removes passkeys and an
// authenticator app (decision_01M644G5305NGN9JB7XJPRGN9H), and makes it public.
// Hosted's activity, graph and its image aren't ported yet.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "~/lib/profile.server";

const m = vi.hoisted(() => ({
  me: null as { id: string; username: string; email: string } | null,
  profile: null as unknown,
  named: [] as [string, string][],
  madePublic: [] as [string, boolean][],
  authenticator: null as { created_at: Date; last_used_at: Date | null } | null,
  renamed: [] as [string, string][],
  rename: { username: "" } as { username: string } | { error: string },
  emailed: [] as [string, string][],
}));

vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: async () => m.me }));
vi.mock("~/lib/workspace-email.server", () => ({ canSendEmail: async () => true }));
vi.mock("~/lib/email-change.server", () => ({
  requestEmailChange: async (id: string, email: string) => {
    m.emailed.push([id, email]);
    return { sent: email };
  },
}));
vi.mock("~/lib/profile.server", () => ({
  loadProfile: async () => m.profile,
  changeUsername: async (id: string, username: string) => {
    m.renamed.push([id, username]);
    return m.rename;
  },
}));
vi.mock("~/lib/passkeys.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/passkeys.server")>()),
  listPasskeys: async () => [
    {
      id: "cred-1",
      transports: ["internal"],
      provider: "iCloud Keychain",
      created_at: new Date("2026-10-28T12:00:00Z"),
      last_used_at: null,
      rp_id: null,
    },
  ],
}));
vi.mock("~/lib/totp.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/totp.server")>()),
  authenticatorOf: async () => m.authenticator,
}));
vi.mock("@braino/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@braino/db")>()),
  setUserName: async (id: string, name: string) => {
    m.named.push([id, name]);
  },
  setUserPublicProfile: async (id: string, on: boolean) => {
    m.madePublic.push([id, on]);
  },
}));

import ProfilePage, { action, loader, meta } from "./users.$username";

const ANA: Profile = {
  person: { id: "user_ana", username: "ana", name: "Ana Ruiz" },
  publicProfile: false,
};

const get = (path: string) => new Request(`https://braino.test${path}`);
const post = (path: string, fields: Record<string, string>) =>
  new Request(`https://braino.test${path}`, { method: "POST", body: new URLSearchParams(fields) });

async function thrown(p: Promise<unknown>): Promise<Response> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
  throw new Error("expected a thrown Response");
}

function render(loaderData: Awaited<ReturnType<typeof loader>>): string {
  const Stub = createRoutesStub([
    { path: "/users/:username", Component: () => createElement(ProfilePage, { loaderData }) },
  ]);
  return renderToStaticMarkup(createElement(Stub, { initialEntries: ["/users/ana"] })).replace(
    /<!-- -->/g,
    "",
  );
}

function shown(data: Awaited<ReturnType<typeof loader>>) {
  if (data.landing) throw new Error("expected the profile, not the landing");
  return data;
}

beforeEach(() => {
  m.me = { id: "user_bo", username: "bo", email: "bo@example.com" };
  m.profile = ANA;
  m.named = [];
  m.madePublic = [];
  m.authenticator = null;
  m.renamed = [];
  m.rename = { username: "" };
  m.emailed = [];
});

describe("the profile's loader", () => {
  // "Making Braino viral": it reveals nothing: a person whose profile isn't
  // public, and a name nobody has, look the same signed out.
  it("shows a signed-out visitor a way in, and nothing about the person", async () => {
    m.me = null;
    const data = await loader({ request: get("/users/ana"), params: { username: "ana" } });
    expect(data).toEqual({ landing: true, signIn: "/?next=%2Fusers%2Fana" });
    const html = render(data);
    expect(html).toContain('href="/?next=%2Fusers%2Fana"');
    expect(html).not.toContain("Ana");
    m.profile = null;
    expect(await loader({ request: get("/users/ana"), params: { username: "ana" } })).toEqual(data);
  });

  it("shows a public profile signed out", async () => {
    m.me = null;
    m.profile = { ...ANA, publicProfile: true };
    const data = shown(await loader({ request: get("/users/ana"), params: { username: "ana" } }));
    expect(data.account).toBeNull();
    expect(render(data)).toContain("Ana Ruiz</h1>");
    expect(meta({ data })).toEqual([{ title: "Ana Ruiz · Braino" }]);
  });

  it("says no one has a name nobody has", async () => {
    m.profile = null;
    const res = await thrown(
      loader({ request: get("/users/nobody"), params: { username: "nobody" } }),
    );
    expect(res.status).toBe(404);
  });

  it("goes to the person's name as they spell it", async () => {
    const res = await thrown(loader({ request: get("/users/ANA"), params: { username: "ANA" } }));
    expect(res.headers.get("location")).toBe("/users/ana");
  });

  it("shows someone else's profile without their account", async () => {
    const data = shown(await loader({ request: get("/users/ana"), params: { username: "ana" } }));
    expect(data.account).toBeNull();
    const html = render(data);
    expect(html).toContain("Ana Ruiz</h1>");
    expect(html).toContain("@ana");
    expect(html).not.toContain('name="email"');
    expect(html).not.toContain("Passkeys");
  });

  it("shows a person their own name, email, password and second factors to change", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    const data = shown(await loader({ request: get("/users/ana"), params: { username: "ana" } }));
    expect(data.account).toEqual({
      email: "ana@example.com",
      canEmail: true,
      passkeys: [
        { id: "cred-1", provider: "iCloud Keychain", added: "Oct 28, 2026", lastUsed: null },
      ],
      authenticator: null,
    });
    const html = render(data);
    const nameField = html.match(/<input[^>]*name="name"[^>]*\/>/)?.[0] ?? "";
    expect(nameField).toContain('value="Ana Ruiz"');
    expect(nameField).toContain('required=""');
    expect(html).toMatch(/<input[^>]*name="username"[^>]*value="ana"/);
    expect(html).toContain("ana@example.com");
    expect(html).toContain('name="email"');
    expect(html).toContain("iCloud Keychain");
    expect(html).toContain("Added Oct 28, 2026");
    expect(html).toContain('href="/secure-account?change=password&amp;next=%2Fusers%2Fana"');
    expect(html).toContain('href="/secure-account?change=passkey&amp;next=%2Fusers%2Fana"');
    expect(html).toContain('href="/secure-account?change=authenticator&amp;next=%2Fusers%2Fana"');
    expect(html).toContain("You have no authenticator app yet.");
    // Their only second factor has no Remove.
    expect(html).not.toContain("Remove</button>");
    expect(html).toContain("Make your profile public");
  });

  it("lets a person with a passkey and an authenticator app remove either", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    m.authenticator = {
      created_at: new Date("2026-10-29T12:00:00Z"),
      last_used_at: new Date("2026-10-30T12:00:00Z"),
    };
    const data = shown(await loader({ request: get("/users/ana"), params: { username: "ana" } }));
    expect(data.account?.authenticator).toEqual({
      added: "Oct 29, 2026",
      lastUsed: "Oct 30, 2026",
    });
    const html = render(data);
    expect(html).toContain("Set up Oct 29, 2026 · Last used Oct 30, 2026");
    expect(html).toContain('value="remove-passkey"');
    expect(html).toContain('value="remove-authenticator"');
    expect(html).toContain("Replace authenticator app");
  });
});

describe("the profile's action", () => {
  it("changes a person's own name", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    const result = await action({
      request: post("/users/ana", { intent: "name", name: "  Ana María Ruiz " }),
      params: { username: "ana" },
    });
    expect(m.named).toEqual([["user_ana", "Ana María Ruiz"]]);
    expect(result).toEqual({ nameSaved: true });
  });

  it("keeps a person's name: a blank one isn't saved", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    const result = await action({
      request: post("/users/ana", { intent: "name", name: "   " }),
      params: { username: "ana" },
    });
    expect(m.named).toEqual([]);
    expect(result).toEqual({ nameError: "Type your name, up to 100 characters." });
  });

  it("changes a person's own username, and goes to their profile at its new address", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    m.rename = { username: "ana-ruiz" };
    const res = await action({
      request: post("/users/ana", { intent: "username", username: "Ana-Ruiz" }),
      params: { username: "ana" },
    });
    expect(m.renamed).toEqual([["user_ana", "Ana-Ruiz"]]);
    expect((res as Response).status).toBe(302);
    expect((res as Response).headers.get("location")).toBe("/users/ana-ruiz");
  });

  it("says why a username can't be had", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    m.rename = { error: "Someone already has that username." };
    const result = await action({
      request: post("/users/ana", { intent: "username", username: "bo" }),
      params: { username: "ana" },
    });
    expect(result).toEqual({ usernameError: "Someone already has that username." });
  });

  it("makes a person's own profile public, and private again", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    const on = await action({
      request: post("/users/ana", { intent: "public", public: "on" }),
      params: { username: "ana" },
    });
    await action({
      request: post("/users/ana", { intent: "public" }),
      params: { username: "ana" },
    });
    expect(m.madePublic).toEqual([
      ["user_ana", true],
      ["user_ana", false],
    ]);
    expect(on).toEqual({ publicSaved: true });
  });

  it("sends a link to confirm a new email", async () => {
    m.me = { id: "user_ana", username: "ana", email: "ana@example.com" };
    const result = await action({
      request: post("/users/ana", { intent: "email", email: "ana@new.example" }),
      params: { username: "ana" },
    });
    expect(m.emailed).toEqual([["user_ana", "ana@new.example"]]);
    expect(result).toEqual({ emailSent: "ana@new.example" });
  });

  it("changes nothing on someone else's profile", async () => {
    const res = await thrown(
      action({
        request: post("/users/ana", { intent: "name", name: "Mallory" }),
        params: { username: "ana" },
      }),
    );
    expect(res.status).toBe(403);
    expect(m.named).toEqual([]);
  });
});
