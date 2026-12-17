// The profile's person and the username change (lib/profile.server.ts) against
// a real Postgres (PGlite): a username follows the rule setup and invitations
// use, is unique in any case, and the old one then names nobody.
import { installTestDatabaseClient } from "@braino/db/test-support";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../../db/src/__tests__/fresh-db";
import { USERNAME_RULE, USERNAME_TAKEN, changeUsername, loadProfile } from "../profile.server";

let db: PGlite;
let restore: () => void;

beforeEach(async () => {
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  await db.exec(
    `INSERT INTO users (id, username, name, email, data) VALUES
       ('user_ana', 'ana', 'Ana Ruiz', 'ana@example.com', '{}'),
       ('user_bo', 'bo', NULL, 'bo@example.com', '{}')`,
  );
});

afterEach(() => restore());

describe("a profile's username", () => {
  it("is found in any case, and not once its person is deactivated", async () => {
    expect(await loadProfile("ANA")).toEqual({
      person: { id: "user_ana", username: "ana", name: "Ana Ruiz" },
      publicProfile: false,
    });
    await db.exec("UPDATE users SET deactivated_at = now() WHERE id = 'user_ana'");
    expect(await loadProfile("ana")).toBeNull();
  });

  it("changes to a free one that follows the rule, and the old one names nobody", async () => {
    expect(await changeUsername("user_ana", "  Ana-Ruiz ")).toEqual({ username: "ana-ruiz" });
    expect(await loadProfile("ana")).toBeNull();
    expect(await loadProfile("ana-ruiz")).toMatchObject({ person: { id: "user_ana" } });
    expect(await changeUsername("user_ana", "BO")).toEqual({ error: USERNAME_TAKEN });
    for (const bad of ["", "-ana", "ana ruiz", "a".repeat(40), "ana!"]) {
      expect(await changeUsername("user_ana", bad)).toEqual({ error: USERNAME_RULE });
    }
  });
});
