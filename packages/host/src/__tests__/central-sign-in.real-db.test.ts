import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { acceptWorkspaceInvitation, createWorkspaceInvitation } from "../account-links.js";
import {
  type CentralAccount,
  CentralSignInError,
  EmailEndingError,
  admitCentralAccount,
  emailEndingAdmits,
  getCentralSignInSettings,
  normalizeEmailEndings,
  setCentralSignInEmailEndings,
  setCentralSignInEnabled,
} from "../central-sign-in.js";
import { removeWorkspaceCollaborator } from "../collaborators.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

let db: PGlite;
let workspaceId: string;
let ownerId: string;

const client = () => db as unknown as PoolClient;
const ISSUER = "https://accounts.braino.dev";

function account(subject: string, email: string, name = "Ada Lovelace"): CentralAccount {
  return { issuer: ISSUER, subject, email, name };
}

beforeEach(async () => {
  db = await freshDb();
  const setup = await initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@acme.test",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$owner$key",
  });
  workspaceId = setup.workspace.id;
  ownerId = setup.owner.id;
});

async function invite(email: string, role: "writer" | "reader" = "writer") {
  return createWorkspaceInvitation(client(), {
    workspaceId,
    actorId: ownerId,
    email,
    role,
    writeTypes: [],
  });
}

async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (error instanceof CentralSignInError) return error.code;
    throw error;
  }
  return "admitted";
}

async function members(): Promise<string[]> {
  const found = await db.query<{ email: string }>(
    `SELECT u.email FROM workspace_users wu JOIN users u ON u.id = wu.user_id
      WHERE wu.workspace_id = $1 ORDER BY u.email`,
    [workspaceId],
  );
  return found.rows.map((row) => row.email);
}

describe("who Log in with Braino lets in", () => {
  it("refuses a central account nobody here invited, and makes no account for it", async () => {
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@else.test") }),
      ),
    ).toBe("not_invited");
    expect(await members()).toEqual(["owner@acme.test"]);
    const users = await db.query("SELECT 1 FROM users WHERE email = 'ada@else.test'");
    expect(users.rows).toHaveLength(0);
  });

  it("lets an invited person join with the invitation's role, once, with no local password", async () => {
    const invitation = await invite("Ada@Else.test", "writer");
    const admitted = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
      invitationToken: invitation.token,
    });
    expect(admitted.admission).toBe("invited");
    const row = await db.query<{
      role: string;
      password_hash: string | null;
      username: string;
      name: string;
    }>(
      `SELECT wu.role, u.password_hash, u.username, u.name
         FROM workspace_users wu JOIN users u ON u.id = wu.user_id WHERE u.id = $1`,
      [admitted.userId],
    );
    expect(row.rows[0]).toEqual({
      role: "writer",
      password_hash: null,
      username: "ada",
      name: "Ada Lovelace",
    });
    // The invitation is spent: nobody creates a password account from it now.
    await expect(
      acceptWorkspaceInvitation(client(), {
        token: invitation.token,
        username: "mallory",
        name: "Mallory",
        passwordHash: "scrypt$m$k",
      }),
    ).rejects.toThrow();
  });

  it("lets an invited person in without the invitation link: the service proved the mailbox", async () => {
    await invite("ada@else.test", "reader");
    const admitted = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ADA@else.test"),
    });
    expect(admitted.admission).toBe("invited");
  });

  it("refuses an invitation link opened by a central account with another email", async () => {
    const invitation = await invite("ada@else.test");
    expect(
      await refusal(
        admitCentralAccount(client(), {
          workspaceId,
          account: account("acc_9", "mallory@else.test"),
          invitationToken: invitation.token,
        }),
      ),
    ).toBe("invitation_other_email");
    expect(await members()).toEqual(["owner@acme.test"]);
  });

  it("refuses a used, revoked or unknown invitation link", async () => {
    expect(
      await refusal(
        admitCentralAccount(client(), {
          workspaceId,
          account: account("acc_1", "ada@else.test"),
          invitationToken: "not-a-token",
        }),
      ),
    ).toBe("invitation_gone");
  });

  it("recognises a member by the central account's id afterwards, whatever its email says", async () => {
    await invite("ada@else.test");
    const first = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
    });
    const again = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@new-address.test"),
    });
    expect(again).toEqual({ userId: first.userId, admission: "member" });
  });

  it("treats a new central account with a member's email as a stranger", async () => {
    await invite("ada@else.test");
    await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
    });
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_2", "ada@else.test") }),
      ),
    ).toBe("other_central_account");
  });

  it("ties a member with a local password to their central account on their first sign-in with it", async () => {
    const admitted = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_owner", "owner@acme.test"),
    });
    expect(admitted).toEqual({ userId: ownerId, admission: "linked" });
    // Their local password stays theirs.
    const owner = await db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = $1",
      [ownerId],
    );
    expect(owner.rows[0]?.password_hash).toBe("scrypt$owner$key");
    expect(
      (
        await admitCentralAccount(client(), {
          workspaceId,
          account: account("acc_owner", "x@y.test"),
        })
      ).admission,
    ).toBe("member");
  });

  it("keeps a removed member out until the owner invites them again, then ties the new invitation to the account that accepts it", async () => {
    await invite("ada@else.test");
    const first = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
    });
    await removeWorkspaceCollaborator(client(), {
      workspaceId,
      actorId: ownerId,
      userId: first.userId,
    });
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@else.test") }),
      ),
    ).toBe("not_invited");

    // They lost their central account, made a new one, and were invited again.
    await invite("ada@else.test", "reader");
    const back = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_2", "ada@else.test"),
    });
    expect(back).toEqual({ userId: first.userId, admission: "invited" });
    // The old central account no longer opens this account.
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@else.test") }),
      ),
    ).toBe("other_central_account");
  });

  it("clears what a returning person signed in with before", async () => {
    const invitation = await invite("ada@else.test");
    const local = await acceptWorkspaceInvitation(client(), {
      token: invitation.token,
      username: "ada",
      name: "Ada",
      passwordHash: "scrypt$ada$key",
    });
    await removeWorkspaceCollaborator(client(), {
      workspaceId,
      actorId: ownerId,
      userId: local.user.id,
    });
    await invite("ada@else.test");
    const back = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
    });
    expect(back.userId).toBe(local.user.id);
    const row = await db.query<{ password_hash: string | null }>(
      "SELECT password_hash FROM users WHERE id = $1",
      [local.user.id],
    );
    expect(row.rows[0]?.password_hash).toBeNull();
  });

  it("keeps a deactivated member out", async () => {
    await invite("ada@else.test");
    const first = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@else.test"),
    });
    await db.query("UPDATE users SET deactivated_at = now() WHERE id = $1", [first.userId]);
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@else.test") }),
      ),
    ).toBe("not_invited");
  });
});

describe("joining by email ending", () => {
  it("is off until the owner lists an ending", async () => {
    expect((await getCentralSignInSettings(client(), workspaceId)).emailEndings).toEqual([]);
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@acme.test") }),
      ),
    ).toBe("not_invited");
  });

  it("lets someone at a listed ending join as a reader", async () => {
    await setCentralSignInEmailEndings(client(), workspaceId, [" @Acme.test "]);
    const admitted = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@acme.test"),
    });
    expect(admitted.admission).toBe("auto_joined");
    const row = await db.query<{ role: string; write_types: string[] }>(
      "SELECT role, write_types FROM workspace_users WHERE user_id = $1",
      [admitted.userId],
    );
    expect(row.rows[0]).toEqual({ role: "reader", write_types: [] });
  });

  it("matches the whole domain, never part of one", async () => {
    await setCentralSignInEmailEndings(client(), workspaceId, ["acme.test"]);
    for (const email of [
      "a@evil-acme.test",
      "a@acme.test.evil.io",
      "a@sub.acme.test",
      "acme.test",
    ]) {
      expect(
        await refusal(
          admitCentralAccount(client(), { workspaceId, account: account(`acc_${email}`, email) }),
        ),
      ).toBe("not_invited");
    }
  });

  it("is no way back for someone the owner removed", async () => {
    await setCentralSignInEmailEndings(client(), workspaceId, ["acme.test"]);
    const first = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@acme.test"),
    });
    await removeWorkspaceCollaborator(client(), {
      workspaceId,
      actorId: ownerId,
      userId: first.userId,
    });
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: account("acc_1", "ada@acme.test") }),
      ),
    ).toBe("removed");
  });

  it("refuses to list a public mail provider or something that isn't a domain", async () => {
    expect(() => normalizeEmailEndings(["gmail.com"])).toThrow(EmailEndingError);
    expect(() => normalizeEmailEndings(["not a domain"])).toThrow(EmailEndingError);
    expect(() => normalizeEmailEndings(["com"])).toThrow(EmailEndingError);
    expect(normalizeEmailEndings(["Acme.test", "@acme.test", "", "b.example"])).toEqual([
      "acme.test",
      "b.example",
    ]);
    // Even if one were stored some other way, it lets nobody in.
    expect(emailEndingAdmits("a@gmail.com", ["gmail.com"])).toBe(false);
  });

  it("gives an invitation's role to someone who has both an invitation and a listed ending", async () => {
    await setCentralSignInEmailEndings(client(), workspaceId, ["acme.test"]);
    await invite("ada@acme.test", "writer");
    const admitted = await admitCentralAccount(client(), {
      workspaceId,
      account: account("acc_1", "ada@acme.test"),
    });
    expect(admitted.admission).toBe("invited");
  });
});

describe("the owner's settings", () => {
  it("is on unless turned off, and keeps the endings when switched", async () => {
    expect((await getCentralSignInSettings(client(), workspaceId)).enabled).toBe(true);
    await setCentralSignInEmailEndings(client(), workspaceId, ["acme.test"]);
    await setCentralSignInEnabled(client(), workspaceId, false);
    expect(await getCentralSignInSettings(client(), workspaceId)).toEqual({
      enabled: false,
      registration: null,
      emailEndings: ["acme.test"],
    });
  });
});

describe("setting up a Braino with a central account", () => {
  it("makes an owner with no local password, known by the central account's id", async () => {
    db = await freshDb();
    const setup = await initializeSingleWorkspace(client(), {
      workspaceHandle: "beta",
      workspaceName: "Beta",
      ownerEmail: "ada@else.test",
      ownerUsername: "ada",
      ownerName: "Ada",
      ownerPasswordHash: null,
      centralAccount: { issuer: ISSUER, subject: "acc_1" },
    });
    const admitted = await admitCentralAccount(client(), {
      workspaceId: setup.workspace.id,
      account: account("acc_1", "ada@else.test"),
    });
    expect(admitted).toEqual({ userId: setup.owner.id, admission: "member" });
  });

  it("still needs a password when no central account is named", async () => {
    db = await freshDb();
    await expect(
      initializeSingleWorkspace(client(), {
        workspaceHandle: "beta",
        workspaceName: "Beta",
        ownerEmail: "ada@else.test",
        ownerUsername: "ada",
        ownerName: "Ada",
        ownerPasswordHash: null,
      }),
    ).rejects.toThrow("Owner password hash is required.");
  });
});

it("never substitutes an email code for an existing local authenticator", async () => {
  await db.query(
    "INSERT INTO authenticator_apps(user_id, secret) SELECT id,'test' FROM users WHERE email='owner@acme.test'",
  );
  const person = account("acc_protected", "owner@acme.test");
  for (const emailProof of ["email_signup", "email_otp"] as const) {
    expect(
      await refusal(
        admitCentralAccount(client(), { workspaceId, account: { ...person, emailProof } }),
      ),
    ).toBe("no_second_factor");
  }
  expect((await db.query("SELECT subject FROM external_identities")).rows).toEqual([]);
  expect((await admitCentralAccount(client(), { workspaceId, account: person })).admission).toBe(
    "linked",
  );
  expect(
    await refusal(
      admitCentralAccount(client(), {
        workspaceId,
        account: { ...person, emailProof: "email_otp" },
      }),
    ),
  ).toBe("no_second_factor");
});
