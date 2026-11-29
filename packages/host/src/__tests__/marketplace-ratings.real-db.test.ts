import type { PoolClient } from "@braino/db";
import { afterEach, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { type MarketplaceRelease, marketplaceCatalog } from "../marketplace-catalog.js";
import {
  marketplaceAction,
  marketplaceView,
  publicMarketplaceDirectory,
} from "../marketplace-management.js";
import { marketplaceStatistics, marketplaceStatisticsReport } from "../marketplace-statistics.js";
import { installPlugin } from "../plugin-installations.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

vi.mock("../marketplace-catalog.js", () => ({
  marketplaceCatalog: vi.fn(),
  downloadMarketplaceComponent: vi.fn(),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("counts installed workspaces and lets their owners replace a single vote across releases", async () => {
  vi.stubEnv("BRAINO_MARKETPLACE_STATISTICS_URL", "");
  const client = (await freshDb()) as unknown as PoolClient;
  const scope = <T>(run: (c: PoolClient) => Promise<T>) => run(client);
  const { workspace, owner } = await initializeSingleWorkspace(client, {
    workspaceHandle: "studio",
    workspaceName: "Studio",
    ownerName: "Owner",
    ownerUsername: "owner",
    ownerEmail: "owner@example.test",
    ownerPasswordHash: "fixture",
  });
  const first = { workspaceId: workspace.id, userId: owner.id };
  const second = { workspaceId: "second", userId: owner.id };
  await client.query(
    "INSERT INTO workspaces(id,handle,name,constitution) VALUES ('second','second','Second','')",
  );
  await client.query("INSERT INTO users(id,data) VALUES ('other_owner','{}'),('writer','{}')");
  await client.query(
    "INSERT INTO workspace_users(workspace_id,user_id,role) VALUES ('second',$1,'owner'),($2,'other_owner','owner'),($2,'writer','writer')",
    [owner.id, workspace.id],
  );
  const release: MarketplaceRelease = {
    manifest: {
      protocolVersion: 2,
      id: "fixture.notes",
      name: "Notes",
      version: "1.0.0",
      capabilities: { "source.pull": 1 },
      permissions: { network: [] },
    },
    publisher: "Fixture",
    description: "Notes",
    digest: "test",
  };
  vi.mocked(marketplaceCatalog).mockResolvedValue([release]);
  const install = (subject: typeof first, version = "1.0.0") =>
    installPlugin(client, {
      ...subject,
      component: Buffer.from("test"),
      manifest: { ...release.manifest, version },
    });
  const action = (
    subject: typeof first,
    installationId: string,
    intent: string,
    rating?: string,
  ) => {
    const form = new FormData();
    form.set("intent", intent);
    form.set("installationId", installationId);
    if (rating !== undefined) form.set("rating", rating);
    return marketplaceAction(scope, subject, form, { host: null, encryptionKey: null });
  };
  const listing = async () => (await publicMarketplaceDirectory(scope)).plugins[0];
  const stats = async (installs: number, ratingCount: number, average: number | null) => {
    const result = await listing();
    expect(result?.statistics).toEqual({ scope: "deployment", installs, ratingCount, average });
    expect(result).not.toHaveProperty("workspaceRating");
    expect(result).not.toHaveProperty("installationId");
  };
  await stats(0, 0, null);
  const a = await install(first);
  const b = await install(second);
  await stats(2, 0, null);
  await action(first, a.id, "rate", "5");
  await action(first, a.id, "rate", "5");
  await stats(2, 1, 5);
  await action(second, b.id, "rate", "1");
  await stats(2, 2, 3);
  await action({ ...first, userId: "other_owner" }, a.id, "rate", "3");
  await stats(2, 2, 2);
  expect((await marketplaceView(scope, first)).plugins[0]?.workspaceRating).toBe(3);
  expect((await marketplaceView(scope, second)).plugins[0]?.workspaceRating).toBe(1);
  for (const score of [undefined, "", "0", "6", "4.5", "x"])
    await expect(action(first, a.id, "rate", score)).rejects.toThrow(/between 1 and 5/);
  await expect(action(first, b.id, "rate", "4")).rejects.toThrow(/unknown plugin installation/i);
  await expect(action({ ...first, userId: "writer" }, a.id, "rate", "4")).rejects.toThrow(/owner/i);
  expect((await install(first, "1.1.0")).id).toBe(a.id);
  await stats(2, 2, 2);
  const report = await marketplaceStatisticsReport(scope);
  expect(report.source).toBeTruthy();
  expect(report.plugins).toEqual([
    { pluginId: "fixture.notes", installs: 2, ratingCount: 2, starTotal: 4 },
  ]);
  await action(first, a.id, "uninstall");
  await stats(1, 1, 1);
  await expect(action(first, a.id, "rate", "5")).rejects.toThrow(/unknown/i);
  const reinstalled = await install(first);
  expect(reinstalled.workspaceRating).toBeNull();
  await stats(2, 1, 1);
});

it("shows weighted shared totals and leaves missing or unreachable statistics unavailable", async () => {
  vi.stubEnv(
    "BRAINO_MARKETPLACE_STATISTICS_URL",
    "https://marketplace.example/v1/plugin-statistics",
  );
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const noLocalRead = vi.fn(() => {
    throw Error("unexpected local read");
  });
  const lookup = () => marketplaceStatistics(noLocalRead, ["notes", "other"]);
  fetcher.mockResolvedValueOnce(
    Response.json({
      plugins: [{ pluginId: "notes", installs: 12, ratingCount: 9, starTotal: 33 }],
    }),
  );
  const shared = await lookup();
  expect(shared("notes")).toEqual({
    scope: "marketplace",
    installs: 12,
    ratingCount: 9,
    average: 33 / 9,
  });
  expect(shared("other")).toBeNull();
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await lookup())("notes")).toBeNull();
  fetcher.mockResolvedValueOnce(
    Response.json({ plugins: [{ pluginId: "notes", installs: 2, ratingCount: 3, starTotal: 12 }] }),
  );
  expect((await lookup())("notes")).toBeNull();
  expect(noLocalRead).not.toHaveBeenCalled();
});
