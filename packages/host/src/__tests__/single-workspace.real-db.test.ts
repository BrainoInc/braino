import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { createCollectionInWorkspace } from "../host.js";
import {
  SingleWorkspaceAlreadyInitializedError,
  getSingleWorkspaceState,
  initializeSingleWorkspace,
} from "../single-workspace.js";

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;

describe("single-workspace host", () => {
  it("creates the sole workspace, its owner, and the standard collections", async () => {
    await expect(getSingleWorkspaceState(client())).resolves.toEqual({ initialized: false });

    const initialized = await initializeSingleWorkspace(client(), {
      workspaceHandle: "acme",
      workspaceName: "Acme",
      ownerEmail: "owner@example.com",
      ownerUsername: "owner",
      ownerName: "Acme Owner",
      ownerPasswordHash: "scrypt$salt$key",
    });

    expect(initialized.workspace).toEqual({
      id: expect.stringMatching(/^workspace_/),
      handle: "acme",
      name: "Acme",
    });
    expect(initialized.owner).toEqual({
      id: expect.stringMatching(/^user_/),
      email: "owner@example.com",
      username: "owner",
      name: "Acme Owner",
      stamp: expect.any(String),
    });

    const collections = await db.query<{ handle: string }>(
      "SELECT handle FROM collections ORDER BY handle",
    );
    expect(collections.rows).toHaveLength(6);
    expect(collections.rows).toContainEqual({ handle: "acme-agents-chats" });
    expect(collections.rows.filter(({ handle }) => handle.endsWith("-decisions"))).toEqual([
      { handle: "acme-decisions" },
    ]);
    const {
      rows: [{ constitution }],
    } = await db.query<{ constitution: string }>(
      "SELECT constitution FROM workspaces WHERE handle='acme'",
    );
    expect(constitution).toContain("categories");
    expect(constitution).toContain("once");
    expect(constitution).not.toContain("Product decisions");
    const { rows } = await db.query(
      "SELECT 1 FROM policies WHERE data::text LIKE '%Product decisions%'",
    );
    expect(rows).toHaveLength(0);

    await expect(getSingleWorkspaceState(client())).resolves.toEqual({
      initialized: true,
      workspace: initialized.workspace,
    });
  });

  it("starts the owner's guide past the audience question when it was already answered", async () => {
    const step = async (audience?: "personal" | "team") => {
      db = await freshDb();
      const { owner } = await initializeSingleWorkspace(client(), {
        workspaceHandle: "acme",
        workspaceName: "Acme",
        ownerEmail: "owner@example.com",
        ownerUsername: "owner",
        ownerName: "Acme Owner",
        ownerPasswordHash: "scrypt$salt$key",
        audience,
      });
      const { rows } = await db.query<{ setup: unknown }>(
        "SELECT data->'collectionSetup' AS setup FROM users WHERE id=$1",
        [owner.id],
      );
      return rows[0]?.setup;
    };
    expect(await step()).toEqual({ step: "agent", personal: null });
    expect(await step("personal")).toEqual({ step: "agent", personal: true });
    expect(await step("team")).toEqual({ step: "agent", personal: false });
  });

  it("refuses a second workspace without changing the existing installation", async () => {
    await initializeSingleWorkspace(client(), {
      workspaceHandle: "acme",
      workspaceName: "Acme",
      ownerEmail: "owner@example.com",
      ownerUsername: "owner",
      ownerName: "Acme Owner",
      ownerPasswordHash: "scrypt$salt$key",
    });

    await expect(
      initializeSingleWorkspace(client(), {
        workspaceHandle: "other",
        workspaceName: "Other",
        ownerEmail: "other@example.com",
        ownerUsername: "other",
        ownerName: "Other Owner",
        ownerPasswordHash: "scrypt$other$key",
      }),
    ).rejects.toBeInstanceOf(SingleWorkspaceAlreadyInitializedError);

    const counts = await db.query<{ workspaces: number; users: number }>(
      `SELECT
         (SELECT count(*)::int FROM workspaces) AS workspaces,
         (SELECT count(*)::int FROM users) AS users`,
    );
    expect(counts.rows[0]).toEqual({ workspaces: 1, users: 1 });
  });

  it("suffixes a taken collection handle with a portable query client", async () => {
    const initialized = await initializeSingleWorkspace(client(), {
      workspaceHandle: "acme",
      workspaceName: "Acme",
      ownerEmail: "owner@example.com",
      ownerUsername: "owner",
      ownerName: "Acme Owner",
      ownerPasswordHash: "scrypt$salt$key",
    });

    const collection = await createCollectionInWorkspace(
      {
        workspaceId: initialized.workspace.id,
        requestedHandle: "acme-glossary",
        createdByUserId: initialized.owner.id,
        templateHandle: "glossary",
        autoSuffix: true,
      },
      client(),
    );

    expect(collection.handle).toBe("acme-glossary-2");
  });
});
