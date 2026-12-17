// The sign-in pieces ported from Hosted Braino after two-factor sign-in, end to
// end against a real Postgres (PGlite) with real WebAuthn checks and passkeys
// from a passkey provider in software: approving a sign-in from a phone,
// changing the password confirmed with a second factor, changing the email by
// a link sent to the new address (decision_01M5EA9HVPXG0SF7FVZWCGXSQ1), the
// name everyone gives on /your-name, and an owner's account reset. Only the
// email is stubbed.
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace, resetCollaboratorAccount } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { SoftAuthenticator } from "../lib/__tests__/soft-authenticator";
import { PASSKEY_FAILED } from "../lib/passkeys.server";
import { hashPassword } from "../lib/password.server";
import { APPROVAL_GONE } from "../lib/phone-approval.server";
import type { Email } from "../lib/workspace-email.server";

const sent = vi.hoisted(() => ({ emails: [] as Email[] }));
vi.mock("~/lib/workspace-email.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/workspace-email.server")>()),
  canSendEmail: async () => true,
  sendWorkspaceEmail: async (email: Email) => {
    sent.emails.push(email);
    return { sent: true };
  },
}));

const { loader: rootLoader } = await import("../root");
const { action: home } = await import("./_index");
const { action: passkeyOptions } = await import("./passkey-options");
const secure = await import("./secure-account");
const confirm = await import("./sign-in.confirm");
const phone = await import("./sign-in.phone");
const approve = await import("./sign-in.approve");
const confirmEmail = await import("./confirm-email");
const yourName = await import("./your-name");

const ORIGIN = "https://braino.acme.example";
const PASSWORD = "correct horse battery staple";
const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

let db: PGlite;
let restore: () => void;
let owner: { id: string; email: string };
let provider: SoftAuthenticator;

/** A browser: the cookies the server set, sent back with every request. */
class Browser {
  readonly cookies = new Map<string, string>();

  take(response: Response): Response {
    for (const header of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = header.split(";");
      const [name = "", ...value] = pair.trim().split("=");
      if (attributes.some((a) => a.trim().toLowerCase() === "max-age=0")) this.cookies.delete(name);
      else this.cookies.set(name, value.join("="));
    }
    return response;
  }

  request(path: string, init: RequestInit = {}): Request {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "));
    return new Request(`${ORIGIN}${path}`, { ...init, headers });
  }

  post(path: string, fields: Record<string, string>): Request {
    return this.request(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  }

  /** The options /passkey-options gives, or its refusal. */
  async options(body: Record<string, string>): Promise<Response> {
    return this.take(
      await passkeyOptions({
        request: this.request("/passkey-options", { method: "POST", body: JSON.stringify(body) }),
      }),
    );
  }

  /** What `provider` signs for a ceremony that uses a passkey. */
  async signed(by: SoftAuthenticator, body: Record<string, string> = { kind: "use" }) {
    const answer = await this.options(body);
    const { options } = (await answer.json()) as { options: never };
    return JSON.stringify(by.get(options));
  }

  async whoami(): Promise<string | null> {
    const root = (await rootLoader({ request: this.request("/") }).catch((e) => e)) as
      | { user: { id: string } | null }
      | Response;
    if (root instanceof Response) return "redirected";
    return root.user?.id ?? null;
  }
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return value;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

async function signInWithPassword(browser: Browser, password = PASSWORD) {
  return browser.take(
    (await caught(() =>
      home({ request: browser.post("/", { intent: "signin", email: owner.email, password }) }),
    )) as Response,
  );
}

/** Sign in all the way, with the password and then the passkey. */
async function signIn(browser: Browser, password = PASSWORD) {
  await signInWithPassword(browser, password);
  const response = await browser.signed(provider);
  return browser.take(
    (await caught(() =>
      confirm.action({ request: browser.post("/sign-in/confirm", { next: "/", response }) }),
    )) as Response,
  );
}

async function rows(sql: string, params: unknown[] = []) {
  return (await db.query(sql, params)).rows;
}

beforeEach(async () => {
  process.env.DOCO_ENCRYPTION_KEY = "k".repeat(40);
  process.env.BRAINO_PUBLIC_HOST = ORIGIN;
  sent.emails = [];
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  const setup = await initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@acme.example",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: await hashPassword(PASSWORD),
  });
  owner = { id: setup.owner.id, email: "owner@acme.example" };
  // The owner's passkey, added right after their first sign-in.
  provider = new SoftAuthenticator(ORIGIN);
  const browser = new Browser();
  await signInWithPassword(browser);
  const answer = await browser.options({ kind: "add" });
  const { options } = (await answer.json()) as { options: never };
  await caught(() =>
    secure.action({
      request: browser.post("/secure-account", {
        change: "passkey",
        next: "/",
        response: JSON.stringify(provider.create(options)),
      }),
    }),
  );
  expect(await rows("SELECT 1 FROM passkeys")).toHaveLength(1);
});

afterEach(() => {
  restore();
  process.env.BRAINO_PUBLIC_HOST = undefined;
});

describe("approving a sign-in from a phone", () => {
  // Alexander Torrenegra, 2026-11-06, signing in on a remote computer with
  // neither his passkey nor the Bluetooth the browser's own phone option needs:
  // the computer shows a QR code, and his phone approves with its passkey.

  /** A computer without the passkey: the password taken, the QR code shown. */
  async function computerAsking() {
    const computer = new Browser();
    await signInWithPassword(computer);
    const shown = await phone.action({
      request: computer.request("/sign-in/phone", {
        method: "POST",
        headers: { "user-agent": WINDOWS_CHROME },
      }),
    });
    const { link, qr, token } = (await shown.json()) as {
      link: string;
      qr: string;
      token: string;
    };
    return { computer, link, qr, token, code: new URL(link).searchParams.get("code") ?? "" };
  }

  async function status(browser: Browser, token: string): Promise<string> {
    const response = await phone.loader({
      request: browser.request(`/sign-in/phone?token=${encodeURIComponent(token)}`),
    });
    return ((await response.json()) as { status: string }).status;
  }

  async function approveOn(browser: Browser, by: SoftAuthenticator, code: string) {
    const response = await browser.signed(by, { kind: "use", approval: code });
    return approve.action({
      request: browser.post("/sign-in/approve", { sign_in: code, response }),
    });
  }

  async function finish(browser: Browser, token: string, fields: Record<string, string> = {}) {
    const result = await caught(() =>
      confirm.action({
        request: browser.post("/sign-in/confirm", { next: "/", ...fields, approval: token }),
      }),
    );
    return result instanceof Response ? browser.take(result) : result;
  }

  it("shows a QR code the phone opens, and signs the computer in once the phone approves with its passkey", async () => {
    const { computer, link, qr, token, code } = await computerAsking();
    expect(link).toMatch(/^https:\/\/braino\.acme\.example\/sign-in\/approve\?code=[\w-]{20,}$/);
    expect(qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await status(computer, token)).toBe("waiting");

    const onPhone = new Browser();
    expect(
      await approve.loader({ request: onPhone.request(`/sign-in/approve?code=${code}`) }),
    ).toMatchObject({
      code,
      pending: { email: owner.email, browser: "Chrome on Windows", place: null },
    });
    expect(await approveOn(onPhone, provider, code)).toEqual({ approved: true });
    // Approving signs the phone in to nothing.
    expect(onPhone.cookies.has("braino_session")).toBe(false);
    expect(await status(computer, token)).toBe("approved");

    const signedIn = (await finish(computer, token, { remember: "on" })) as Response;
    expect(signedIn.headers.get("location")).toBe("/");
    expect(await computer.whoami()).toBe(owner.id);
    expect(computer.cookies.has("braino_device")).toBe(true);
    // It works once.
    expect(await rows("SELECT 1 FROM phone_approvals")).toHaveLength(0);
    expect(
      await approve.loader({ request: onPhone.request(`/sign-in/approve?code=${code}`) }),
    ).toMatchObject({ pending: null });
  });

  it("refuses another account's passkey on the phone", async () => {
    const { computer, token, code } = await computerAsking();
    // The same passkey, but another account's.
    await db.query(
      `INSERT INTO users (id, username, name, email, data)
       VALUES ('user_bob', 'bob', 'Bob', 'bob@acme.example', '{}')`,
    );
    await db.query("UPDATE passkeys SET user_id = 'user_bob'");
    expect(await approveOn(new Browser(), provider, code)).toEqual({ error: PASSKEY_FAILED });
    expect(await status(computer, token)).toBe("waiting");
    expect(await finish(computer, token)).toEqual({ error: APPROVAL_GONE });
    expect(computer.cookies.has("braino_session")).toBe(false);
  });

  it("starts a phone's passkey ceremony only for a waiting approval", async () => {
    const phoneBrowser = new Browser();
    expect((await phoneBrowser.options({ kind: "use" })).status).toBe(401);
    expect((await phoneBrowser.options({ kind: "use", approval: "made-up" })).status).toBe(401);
    const { code } = await computerAsking();
    expect((await phoneBrowser.options({ kind: "use", approval: code })).status).toBe(200);
  });

  it("signs in only the browser that showed the code, even one with the password", async () => {
    const { token, code } = await computerAsking();
    // Someone else with the password, who saw the code on the screen.
    const other = new Browser();
    await signInWithPassword(other);
    const theirs = (await (
      await phone.action({ request: other.request("/sign-in/phone", { method: "POST" }) })
    ).json()) as { token: string };
    await approveOn(new Browser(), provider, code);
    expect(await status(other, theirs.token)).toBe("waiting");
    for (const approval of [theirs.token, code]) {
      expect(await finish(other, approval)).toEqual({ error: APPROVAL_GONE });
    }
    expect(other.cookies.has("braino_session")).toBe(false);
    expect(await status(new Browser(), token)).toBe("approved");
  });

  it("lasts five minutes", async () => {
    const { computer, token, code } = await computerAsking();
    await db.query("UPDATE phone_approvals SET created_at = now() - interval '6 minutes'");
    const onPhone = new Browser();
    expect(
      await approve.loader({ request: onPhone.request(`/sign-in/approve?code=${code}`) }),
    ).toMatchObject({ pending: null });
    expect(await status(computer, token)).toBe("gone");
    expect(await finish(computer, token)).toEqual({ error: APPROVAL_GONE });
  });

  it("is shown only after the password, for an account with a passkey", async () => {
    const nobody = await phone.action({
      request: new Browser().request("/sign-in/phone", { method: "POST" }),
    });
    expect(nobody.status).toBe(401);
    await db.query("DELETE FROM passkeys");
    await db.query(
      `INSERT INTO authenticator_apps (user_id, secret, last_step)
       VALUES ($1, 'x', 0)`,
      [owner.id],
    );
    const computer = new Browser();
    await signInWithPassword(computer);
    const refused = await phone.action({
      request: computer.request("/sign-in/phone", { method: "POST" }),
    });
    expect(refused.status).toBe(400);
    expect(await rows("SELECT 1 FROM phone_approvals")).toHaveLength(0);
  });
});

describe("changing the password while signed in", () => {
  it("is confirmed with a passkey, never the password, and ends every other session", async () => {
    const browser = new Browser();
    await signIn(browser);
    const other = new Browser();
    await signIn(other);
    expect(
      await secure.loader({ request: browser.request("/secure-account?change=password") }),
    ).toMatchObject({ change: "password", steps: { password: "new", add: null } });

    // Nothing but one of the account's passkeys confirms it.
    const fields = { change: "password", next: "/", new_password: "a brand new password" };
    expect(
      await secure.action({
        request: browser.post("/secure-account", {
          ...fields,
          response: await browser.signed(new SoftAuthenticator(ORIGIN)).catch(() => "{}"),
        }),
      }),
    ).toEqual({ error: PASSKEY_FAILED });
    expect(
      await secure.action({
        request: browser.post("/secure-account", {
          ...fields,
          new_password: "short",
          response: await browser.signed(provider),
        }),
      }),
    ).toEqual({ error: "Use at least 12 characters." });

    const response = await browser.signed(provider);
    const saved = browser.take(
      (await caught(() =>
        secure.action({ request: browser.post("/secure-account", { ...fields, response }) }),
      )) as Response,
    );
    expect(saved.headers.get("location")).toBe("/");
    expect(await browser.whoami()).toBe(owner.id);
    expect(await other.whoami()).toBeNull();

    expect(
      await home({
        request: new Browser().post("/", {
          intent: "signin",
          email: owner.email,
          password: PASSWORD,
        }),
      }),
    ).toEqual({ error: "Email or password is incorrect." });
    const after = await signInWithPassword(new Browser(), "a brand new password");
    expect(after.headers.get("location")).toBe("/sign-in/confirm");
  });

  it("sets up a second factor first on an account without one", async () => {
    await db.query("DELETE FROM passkeys");
    const browser = new Browser();
    await signInWithPassword(browser);
    expect(
      await secure.loader({ request: browser.request("/secure-account?change=password") }),
    ).toMatchObject({ change: null, steps: { password: "given", add: "passkey" } });
  });
});

describe("changing the email", () => {
  it("emails a link to the new address, which only the account confirms, signed in", async () => {
    const browser = new Browser();
    await signIn(browser);
    expect(
      await secure.action({
        request: browser.post("/secure-account", { intent: "email", email: owner.email }),
      }),
    ).toEqual({ error: "That's already your address." });
    expect(
      await secure.action({
        request: browser.post("/secure-account", { intent: "email", email: "Owner@New.Example" }),
      }),
    ).toEqual({ emailSent: "owner@new.example" });
    const [email] = sent.emails;
    expect(email?.to).toBe("owner@new.example");
    expect(email?.subject).toBe("Confirm your new Braino email address");
    const link = /https:\S+/.exec(email?.text ?? "")?.[0] ?? "";
    expect(link).toMatch(/^https:\/\/braino\.acme\.example\/confirm-email\?token=/);
    const path = link.slice(ORIGIN.length);

    // Opening it signed out leads to sign in, and back; opening it changes nothing.
    const signedOut = (await caught(() =>
      confirmEmail.loader({ request: new Browser().request(path) }),
    )) as Response;
    expect(signedOut.headers.get("location")).toBe(`/?next=${encodeURIComponent(path)}`);
    const shown = await confirmEmail.loader({ request: browser.request(path) });
    expect(shown).toMatchObject({ to: "owner@new.example" });
    expect(await rows("SELECT email FROM users WHERE id = $1", [owner.id])).toEqual([
      { email: owner.email },
    ]);

    const token = new URL(link).searchParams.get("token") ?? "";
    expect(
      await confirmEmail.action({ request: new Browser().post("/confirm-email", { token }) }),
    ).toEqual({ error: expect.stringContaining("another account") });
    expect(
      await confirmEmail.action({ request: browser.post("/confirm-email", { token }) }),
    ).toEqual({ email: "owner@new.example" });
    expect(await rows("SELECT email FROM users WHERE id = $1", [owner.id])).toEqual([
      { email: "owner@new.example" },
    ]);
    // It works only while the account still has the address it replaces.
    expect(
      await confirmEmail.action({ request: browser.post("/confirm-email", { token }) }),
    ).toEqual({ error: "This link has expired or was already used." });
  });

  it("refuses an address another account has", async () => {
    await db.query(
      `INSERT INTO users (id, username, name, email, data)
       VALUES ('user_other', 'other', 'Other', 'taken@acme.example', '{}')`,
    );
    const browser = new Browser();
    await signIn(browser);
    expect(
      await secure.action({
        request: browser.post("/secure-account", { intent: "email", email: "taken@acme.example" }),
      }),
    ).toEqual({ error: "That address already has a Braino account." });
    expect(sent.emails).toHaveLength(0);
  });
});

describe("the name a person gives Braino", () => {
  it("is asked for once the account is secure, starting from a guess from the email", async () => {
    await db.query(
      "UPDATE users SET name = NULL, email = 'ana.maria_ruiz+work@acme.example' WHERE id = $1",
      [owner.id],
    );
    owner.email = "ana.maria_ruiz+work@acme.example";
    const browser = new Browser();
    await signIn(browser);
    const gate = (await caught(() =>
      rootLoader({ request: browser.request("/times?day=1") }),
    )) as Response;
    expect(gate.headers.get("location")).toBe(
      `/your-name?next=${encodeURIComponent("/times?day=1")}`,
    );
    const next = "/times?day=1";
    const page = await yourName.loader({
      request: browser.request(`/your-name?next=${encodeURIComponent(next)}`),
    });
    expect(page).toEqual({ next, suggestion: "Ana Maria Ruiz" });

    expect(
      await yourName.action({ request: browser.post("/your-name", { name: "   ", next }) }),
    ).toEqual({ error: "Type your name, up to 100 characters." });
    const saved = (await caught(() =>
      yourName.action({ request: browser.post("/your-name", { name: "  Ana   María ", next }) }),
    )) as Response;
    expect(saved.headers.get("location")).toBe(next);
    expect(await rows("SELECT name FROM users WHERE id = $1", [owner.id])).toEqual([
      { name: "Ana María" },
    ]);
    // Not asked twice, and never sent to another site.
    const again = (await caught(() =>
      yourName.loader({ request: browser.request("/your-name?next=https://evil.example") }),
    )) as Response;
    expect(again.headers.get("location")).toBe("/");
  });

  it("isn't asked before the second factor", async () => {
    await db.query("UPDATE users SET name = NULL WHERE id = $1", [owner.id]);
    await db.query("DELETE FROM passkeys");
    const browser = new Browser();
    await signInWithPassword(browser);
    const gate = (await caught(() => rootLoader({ request: browser.request("/") }))) as Response;
    expect(gate.headers.get("location")).toBe("/secure-account?next=%2F");
  });
});

describe("an owner's account reset", () => {
  it("moves a collaborator to a checked address and clears every sign-in credential", async () => {
    const workspace = (await rows("SELECT id FROM workspaces LIMIT 1"))[0] as { id: string };
    await db.query(
      `INSERT INTO users (id, username, name, email, password_hash, data)
       VALUES ('user_ana', 'ana', 'Ana', 'ana@old.example', 'x', '{}')`,
    );
    await db.query(
      "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ($1, 'user_ana', 'writer')",
      [workspace.id],
    );
    await db.query(
      "INSERT INTO authenticator_apps (user_id, secret, last_step) VALUES ('user_ana', 'x', 0)",
    );
    const before = (await rows("SELECT stamp FROM users WHERE id = 'user_ana'"))[0];
    const client = db as unknown as PoolClient;
    const input = { workspaceId: workspace.id, actorId: owner.id, userId: "user_ana" };

    await expect(
      resetCollaboratorAccount(client, { ...input, userId: owner.id, email: "x@acme.example" }),
    ).rejects.toThrow("Ask another owner");
    await expect(
      resetCollaboratorAccount(client, { ...input, email: owner.email }),
    ).rejects.toThrow("another Braino account");
    await expect(resetCollaboratorAccount(client, { ...input, email: "nope" })).rejects.toThrow(
      "valid email",
    );
    await expect(
      resetCollaboratorAccount(client, { ...input, actorId: "user_ana", email: "a@b.example" }),
    ).rejects.toThrow();

    expect(
      await resetCollaboratorAccount(client, { ...input, email: " Ana@New.Example " }),
    ).toEqual({ email: "ana@new.example", name: "Ana" });
    expect(
      await rows(
        "SELECT email, password_hash, stamp <> $1 AS new_stamp FROM users WHERE id = 'user_ana'",
        [(before as { stamp: string }).stamp],
      ),
    ).toEqual([{ email: "ana@new.example", password_hash: null, new_stamp: true }]);
    expect(await rows("SELECT 1 FROM authenticator_apps WHERE user_id = 'user_ana'")).toEqual([]);
    expect(await rows("SELECT reason FROM audit_events WHERE entity_id = 'user_ana'")).toEqual([
      { reason: "Owner account reset" },
    ]);
  });
});
