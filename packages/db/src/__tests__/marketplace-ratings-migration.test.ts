import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it, onTestFinished } from "vitest";

it("keeps existing installations unrated and retains votes and the reporting identity on replay", async () => {
  const db = new PGlite();
  onTestFinished(() => db.close());
  await db.exec(`
    CREATE TABLE plugin_installations (id text PRIMARY KEY, workspace_id text, manifest jsonb);
    INSERT INTO plugin_installations VALUES ('installed','workspace','{"id":"fixture.notes"}');
  `);
  const migration = await readFile(
    new URL("../../migrations/031_marketplace_ratings.sql", import.meta.url),
    "utf8",
  );
  await db.exec(migration);
  expect((await db.query("SELECT workspace_rating FROM plugin_installations")).rows).toEqual([
    { workspace_rating: null },
  ]);
  const identity = () =>
    db
      .query<{ id: string }>("SELECT id FROM marketplace_statistics_source")
      .then((result) => result.rows);
  const source = await identity();
  expect(source).toHaveLength(1);
  await expect(db.exec("UPDATE plugin_installations SET workspace_rating = 6")).rejects.toThrow();
  await db.exec("UPDATE plugin_installations SET workspace_rating = 4");
  await db.exec(migration);
  expect(await identity()).toEqual(source);
  expect((await db.query("SELECT workspace_rating FROM plugin_installations")).rows).toEqual([
    { workspace_rating: 4 },
  ]);
});
