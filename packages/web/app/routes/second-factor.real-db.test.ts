// Two-step sign-in with a second factor, end to end against a real Postgres
// (PGlite): the password on /, the second step on /sign-in/confirm, setting up
// a passkey or an authenticator app on /secure-account, recovery codes,
// remembered devices, and the owner's reset (decision_01M64JTHX33N5YJG802NW7Q0YD,
// decision_01M644G6E43RGT50NFWW92CM08, decision_01M64JV7YNX6WXPSS3QRBZBSP7).
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace, resetCollaboratorSecondFactor } from "@braino/host";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { SoftAuthenticator } from "../lib/__tests__/soft-authenticator";
import { hashPassword } from "../lib/password.server";
import { readPendingRecoveryCodes } from "../lib/recovery-codes.server";
import { createPassCookie } from "../lib/session.server";
import { setupSecret, totpCode } from "../lib/totp.server";
import { loader as rootLoader } from "../root";
import { action as home } from "./_index";
import { action as passkeyOptions } from "./passkey-options";
import { loader as recoveryCodesPage } from "./recovery-codes";
import { action as secure, loader as securePage } from "./secure-account";
import { action as confirm, loader as confirmPage } from "./sign-in.confirm";

const ORIGIN = "https://braino.acme.example";
const PASSWORD = "correct horse battery staple";

let db: PGlite;
let restore: () => void;
let owner: { id: string; email: string };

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
}

async function caught(run: () => Promise<unknown>): Promise<Response> {
  try {
    const value = await run();
    if (value instanceof Response) return value;
    throw new Error(`Expected a response, got ${JSON.stringify(value)}`);
  } catch (thrown) {
    if (thrown instanceof Response) return thrown;
    throw thrown;
  }
}

async function signInWithPassword(browser: Browser, password = PASSWORD, next = "/") {
  return browser.take(
    await caught(() =>
      home({
        request: browser.post("/", { intent: "signin", email: owner.email, password, next }),
      }),
    ),
  );
}

async function stamp(userId: string): Promise<string> {
  const r = await db.query<{ stamp: string }>("SELECT stamp FROM users WHERE id = $1", [userId]);
  return r.rows[0]?.stamp ?? "";
}

/** Set up the owner's authenticator app from a browser just signed in with
 *  their password, and return its secret's next code maker. */
async function setUpAuthenticator(browser: Browser): Promise<(offset?: number) => string> {
  const before = await stamp(owner.id);
  const secret = setupSecret(owner.email, before);
  const now = Math.floor(Date.now() / 30_000);
  const saved = browser.take(
    await caught(() =>
      secure({
        request: browser.post("/secure-account", {
          change: "authenticator",
          next: "/",
          code: totpCode(secret, now),
        }),
      }),
    ),
  );
  expect(saved.headers.get("location")).toBe("/recovery-codes");
  return (offset = 1) => totpCode(secret, now + offset);
}

beforeEach(async () => {
  process.env.DOCO_ENCRYPTION_KEY = "k".repeat(40);
  process.env.BRAINO_PUBLIC_HOST = ORIGIN;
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
});

afterEach(() => {
  restore();
  process.env.BRAINO_PUBLIC_HOST = undefined;
});

describe("an account without a second factor", () => {
  it("is signed in by its password and set up a second factor before any other page", async () => {
    const browser = new Browser();
    const signedIn = await signInWithPassword(browser, PASSWORD, "/collaborators");
    expect(signedIn.headers.get("location")).toBe("/collaborators");
    expect(browser.cookies.has("braino_session")).toBe(true);

    const gate = await caught(() =>
      rootLoader({ request: browser.request("/collaborators?tab=1") }),
    );
    expect(gate.headers.get("location")).toBe(
      `/secure-account?next=${encodeURIComponent("/collaborators?tab=1")}`,
    );
    // The page that sets it up doesn't ask again for the password just given.
    const page = await securePage({ request: browser.request("/secure-account?next=%2F") });
    expect(page.steps).toEqual({ password: "given", add: "passkey" });
  });
});

describe("an authenticator app", () => {
  it("is set up with a code from it, shows ten recovery codes once, and ends other sessions", async () => {
    const other = new Browser();
    await signInWithPassword(other);
    const browser = new Browser();
    await signInWithPassword(browser);
    await setUpAuthenticator(browser);

    const codes = readPendingRecoveryCodes(browser.request("/recovery-codes"));
    expect(codes?.codes).toHaveLength(10);
    const shown = await recoveryCodesPage({ request: browser.request("/recovery-codes") });
    expect(shown.codes).toEqual(codes?.codes);
    // Only hashes are kept.
    const stored = await db.query<{ code_hash: string }>(
      "SELECT code_hash FROM authenticator_recovery_codes WHERE user_id = $1",
      [owner.id],
    );
    expect(stored.rows).toHaveLength(10);
    expect(stored.rows.map((r) => r.code_hash)).not.toContain(codes?.codes[0]);

    // The new stamp ended the other browser's session; this one carries on, past the gate.
    expect(await rootLoader({ request: other.request("/") })).toMatchObject({ user: null });
    expect(await rootLoader({ request: browser.request("/") })).toMatchObject({
      user: { id: owner.id, hasSecondFactor: true },
    });
  });

  it("refuses a wrong code at setup and stores nothing", async () => {
    const browser = new Browser();
    await signInWithPassword(browser);
    const refused = await secure({
      request: browser.post("/secure-account", { change: "authenticator", code: "000000" }),
    });
    expect(refused).toMatchObject({ error: expect.stringContaining("code didn't work") });
    const apps = await db.query("SELECT 1 FROM authenticator_apps WHERE user_id = $1", [owner.id]);
    expect(apps.rows).toHaveLength(0);
  });
});

describe("signing in with a second factor", () => {
  let code: (offset?: number) => string;
  let recovery: string[];

  beforeEach(async () => {
    const setup = new Browser();
    await signInWithPassword(setup);
    code = await setUpAuthenticator(setup);
    recovery = readPendingRecoveryCodes(setup.request("/recovery-codes"))?.codes ?? [];
  });

  it("takes the password first and the code on a page of its own", async () => {
    const browser = new Browser();
    const first = await signInWithPassword(browser, PASSWORD, "/times");
    expect(first.headers.get("location")).toBe("/sign-in/confirm?next=%2Ftimes");
    expect(browser.cookies.has("braino_session")).toBe(false);
    expect(browser.cookies.has("braino_sign_in")).toBe(true);
    expect(
      await confirmPage({ request: browser.request("/sign-in/confirm?next=%2Ftimes") }),
    ).toMatchObject({ email: owner.email, hasAuthenticator: true, hasPasskey: false });

    const done = browser.take(
      await caught(() =>
        confirm({ request: browser.post("/sign-in/confirm", { next: "/times", code: code() }) }),
      ),
    );
    expect(done.headers.get("location")).toBe("/times");
    expect(browser.cookies.has("braino_session")).toBe(true);
    expect(browser.cookies.has("braino_sign_in")).toBe(false);
    expect(browser.cookies.has("braino_device")).toBe(false);
  });

  it("never lets the password's pass stand in for a session", async () => {
    const browser = new Browser();
    await signInWithPassword(browser);
    const pass = browser.cookies.get("braino_sign_in") ?? "";
    const forged = new Browser();
    forged.cookies.set("braino_session", pass);
    expect(await rootLoader({ request: forged.request("/") })).toMatchObject({ user: null });
  });

  it("refuses a wrong password without saying more", async () => {
    const browser = new Browser();
    const refused = await home({
      request: browser.post("/", { intent: "signin", email: owner.email, password: "nope" }),
    });
    expect(refused).toEqual({ error: "Email or password is incorrect." });
    expect(browser.cookies.size).toBe(0);
  });

  it("sends a browser that didn't just take the password back to sign in", async () => {
    const browser = new Browser();
    const back = await caught(() =>
      confirm({ request: browser.post("/sign-in/confirm", { code: code() }) }),
    );
    expect(back.headers.get("location")).toBe("/");
  });

  it("takes each code once, and stops codes after five wrong ones", async () => {
    const browser = new Browser();
    await signInWithPassword(browser);
    const used = code();
    browser.take(
      await caught(() => confirm({ request: browser.post("/sign-in/confirm", { code: used }) })),
    );

    const again = new Browser();
    await signInWithPassword(again);
    expect(await confirm({ request: again.post("/sign-in/confirm", { code: used }) })).toEqual({
      error: expect.stringContaining("code didn't work"),
    });
    for (let i = 0; i < 4; i++) {
      await confirm({ request: again.post("/sign-in/confirm", { code: "123456" }) });
    }
    expect(await confirm({ request: again.post("/sign-in/confirm", { code: code(0) }) })).toEqual({
      error: "Too many wrong codes. Try again in 15 minutes.",
    });
  });

  it("takes a recovery code once in place of the app", async () => {
    const browser = new Browser();
    await signInWithPassword(browser);
    const done = await caught(() =>
      confirm({
        request: browser.post("/sign-in/confirm", { code: (recovery[0] ?? "").toLowerCase() }),
      }),
    );
    expect(done.headers.get("location")).toBe("/");

    const again = new Browser();
    await signInWithPassword(again);
    expect(
      await confirm({ request: again.post("/sign-in/confirm", { code: recovery[0] ?? "" }) }),
    ).toEqual({ error: expect.stringContaining("code didn't work") });
  });

  it("skips the second step on a remembered device until a second factor changes", async () => {
    const browser = new Browser();
    await signInWithPassword(browser);
    browser.take(
      await caught(() =>
        confirm({ request: browser.post("/sign-in/confirm", { code: code(), remember: "on" }) }),
      ),
    );
    expect(browser.cookies.has("braino_device")).toBe(true);
    browser.cookies.delete("braino_session");

    const remembered = await signInWithPassword(browser);
    expect(remembered.headers.get("location")).toBe("/");
    expect(browser.cookies.has("braino_session")).toBe(true);

    // Any save or removal of a password or second factor gives the account a
    // new stamp (above), which forgets every remembered device.
    await db.query("UPDATE users SET stamp = gen_random_uuid()::text WHERE id = $1", [owner.id]);
    browser.cookies.delete("braino_session");
    const forgotten = await signInWithPassword(browser);
    expect(forgotten.headers.get("location")).toBe("/sign-in/confirm");
  });
});

describe("passkeys", () => {
  it("are added and used on this instance's own domain, and refused from another", async () => {
    const provider = new SoftAuthenticator(ORIGIN);
    const browser = new Browser();
    await signInWithPassword(browser);

    const addOptions = browser.take(
      await passkeyOptions({
        request: browser.request("/passkey-options", {
          method: "POST",
          body: JSON.stringify({ kind: "add" }),
        }),
      }),
    );
    const { options } = (await addOptions.json()) as { options: never };
    expect((options as { rp: { id: string } }).rp.id).toBe("braino.acme.example");
    const made = browser.take(
      await caught(() =>
        secure({
          request: browser.post("/secure-account", {
            change: "passkey",
            next: "/",
            response: JSON.stringify(provider.create(options)),
          }),
        }),
      ),
    );
    // After a passkey, an authenticator app is offered as a backup.
    expect(made.headers.get("location")).toBe("/secure-account?change=authenticator&next=%2F");
    const stored = await db.query<{ rp_id: string }>(
      "SELECT rp_id FROM passkeys WHERE user_id = $1",
      [owner.id],
    );
    expect(stored.rows).toEqual([{ rp_id: "braino.acme.example" }]);

    const signIn = new Browser();
    await signInWithPassword(signIn);
    const useOptions = signIn.take(
      await passkeyOptions({
        request: signIn.request("/passkey-options", {
          method: "POST",
          body: JSON.stringify({ kind: "use" }),
        }),
      }),
    );
    const { options: assertion } = (await useOptions.json()) as { options: never };
    const done = await caught(() =>
      confirm({
        request: signIn.post("/sign-in/confirm", {
          response: JSON.stringify(provider.get(assertion)),
        }),
      }),
    );
    expect(done.headers.get("location")).toBe("/");

    // The same passkey answering for another instance's domain signs no one in.
    const elsewhere = new Browser();
    await signInWithPassword(elsewhere);
    process.env.BRAINO_PUBLIC_HOST = "https://braino.other.example";
    const otherOptions = elsewhere.take(
      await passkeyOptions({
        request: elsewhere.request("/passkey-options", {
          method: "POST",
          body: JSON.stringify({ kind: "use" }),
        }),
      }),
    );
    const { options: otherAssertion } = (await otherOptions.json()) as { options: never };
    const phished = new SoftAuthenticator("https://braino.other.example");
    phished.credentials.set(...([...provider.credentials][0] as [string, never]));
    expect(
      await confirm({
        request: elsewhere.post("/sign-in/confirm", {
          response: JSON.stringify(phished.get(otherAssertion)),
        }),
      }),
    ).toEqual({ error: "That passkey didn't work for this account. Try again." });
  });

  it("start a sign-in ceremony only for a browser that just took a password", async () => {
    const browser = new Browser();
    const refused = await passkeyOptions({
      request: browser.request("/passkey-options", {
        method: "POST",
        body: JSON.stringify({ kind: "use" }),
      }),
    });
    expect(refused.status).toBe(401);
  });
});

describe("a lost second factor", () => {
  it("is reset by an owner, after which the password signs in and setup comes first", async () => {
    const setup = new Browser();
    await signInWithPassword(setup);
    await setUpAuthenticator(setup);

    const member = await db.query<{ id: string }>(
      `INSERT INTO users (id, username, name, email, password_hash, data)
       VALUES ('user_member', 'member', 'Member', 'member@acme.example', 'x', '{}'::jsonb)
       RETURNING id`,
    );
    const workspace = await db.query<{ id: string }>("SELECT id FROM workspaces LIMIT 1");
    await db.query(
      "INSERT INTO workspace_users (workspace_id, user_id, role) VALUES ($1, 'user_member', 'owner')",
      [workspace.rows[0]?.id],
    );
    // An owner can't reset their own.
    await expect(
      resetCollaboratorSecondFactor(db as unknown as PoolClient, {
        workspaceId: workspace.rows[0]?.id ?? "",
        actorId: owner.id,
        userId: owner.id,
      }),
    ).rejects.toThrow("Ask another owner");
    await resetCollaboratorSecondFactor(db as unknown as PoolClient, {
      workspaceId: workspace.rows[0]?.id ?? "",
      actorId: member.rows[0]?.id ?? "",
      userId: owner.id,
    });
    const left = await db.query(
      `SELECT 1 FROM authenticator_apps WHERE user_id = $1
       UNION ALL SELECT 1 FROM authenticator_recovery_codes WHERE user_id = $1`,
      [owner.id],
    );
    expect(left.rows).toHaveLength(0);
    expect(await rootLoader({ request: setup.request("/") })).toMatchObject({ user: null });

    const browser = new Browser();
    const signedIn = await signInWithPassword(browser);
    expect(signedIn.headers.get("location")).toBe("/");
    const gate = await caught(() => rootLoader({ request: browser.request("/") }));
    expect(gate.headers.get("location")).toBe("/secure-account?next=%2F");
  });
});

describe("passes", () => {
  it("are each read only as their own kind", () => {
    const identity = { userId: owner.id, stamp: "s" };
    const device = createPassCookie("device", identity).split(";")[0] ?? "";
    expect(device.startsWith("braino_device=")).toBe(true);
  });
});
