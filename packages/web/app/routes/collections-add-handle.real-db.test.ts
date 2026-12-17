// Adding a collection, against a real Postgres (PGlite): the owner chooses its
// handle and visibility, and a taken handle is refused with a free one offered.
// Hosted Braino's /new-collection asks the same (routes/new-collection.tsx).
import type { PoolClient } from "@braino/db";
import { installTestDatabaseClient } from "@braino/db/test-support";
import { initializeSingleWorkspace } from "@braino/host";
import { BUILT_IN_COLLECTIONS } from "@braino/host/marketplace";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db";
import { createSessionCookie } from "../lib/session.server";
import { action, loader } from "./collections.add.$listingId";

vi.mock("@braino/host/marketplace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@braino/host/marketplace")>();
  // Braino's own collections only: the marketplace is not reached in tests.
  return {
    ...actual,
    collectionCatalog: async () => ({
      releases: [...actual.BUILT_IN_COLLECTIONS],
      marketplaceUnavailable: true,
    }),
  };
});

const HOST = "https://knowledge.example";
const ideas = BUILT_IN_COLLECTIONS.find(
  (release) => release.collection.template === "ideas",
)?.collection;

let db: PGlite;
let restore: () => void;
let cookie: string;

beforeEach(async () => {
  process.env.DOCO_ENCRYPTION_KEY = "k".repeat(40);
  db = await freshDb();
  restore = installTestDatabaseClient(db);
  const setup = await initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  cookie =
    createSessionCookie({ userId: setup.owner.id, stamp: setup.owner.stamp }).split(";")[0] ?? "";
});
afterEach(() => restore());

function add(fields: Record<string, string>): Promise<unknown> {
  const listingId = ideas?.id ?? "";
  return action({
    request: new Request(`${HOST}/collections/add/${listingId}`, {
      method: "POST",
      headers: { cookie, origin: HOST, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ intent: "add", ...fields }),
    }),
    params: { listingId },
  }).catch((thrown) => thrown);
}

describe("adding a collection", () => {
  it("offers a free handle, since the workspace already has acme-ideas", async () => {
    const page = await loader({
      request: new Request(`${HOST}/collections/add/${ideas?.id}`, { headers: { cookie } }),
      params: { listingId: ideas?.id ?? "" },
    });
    expect(page.suggestedHandle).toBe("acme-ideas-2");
  });

  it("makes it with the handle and visibility the owner chose", async () => {
    const result = (await add({
      collection_handle: "Team-Ideas",
      visibility: "public",
    })) as Response;
    expect(result.headers.get("Location")).toBe("/team-ideas");
    const row = await db.query<{ visibility: string; template: string }>(
      "SELECT visibility, data->>'template_handle' AS template FROM collections WHERE handle = 'team-ideas'",
    );
    expect(row.rows[0]).toEqual({ visibility: "public", template: "ideas" });
  });

  it("refuses a taken handle and suggests a free one", async () => {
    const result = (await add({ collection_handle: "acme-ideas", visibility: "private" })) as {
      data: { error: string; suggestedHandle: string };
      init: { status: number };
    };
    expect(result.init.status).toBe(409);
    expect(result.data).toMatchObject({
      error: 'Handle "acme-ideas" is already taken. Suggested: "acme-ideas-2".',
      suggestedHandle: "acme-ideas-2",
    });
    const count = await db.query("SELECT 1 FROM collections WHERE handle LIKE 'acme-ideas%'");
    expect(count.rows).toHaveLength(1);
  });

  it("refuses a malformed handle", async () => {
    const result = (await add({ collection_handle: "-nope" })) as {
      data: { error: string };
      init: { status: number };
    };
    expect(result.init.status).toBe(400);
  });
});
