import { marketplaceStatisticsReport } from "@braino/host/marketplace";
import { afterEach, expect, it, vi } from "vitest";
import { loader } from "./api.v1.marketplace.statistics";

vi.mock("@braino/host/marketplace", () => ({ marketplaceStatisticsReport: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
const report = (authorization?: string) =>
  loader({
    request: new Request("https://braino.example/api/v1/marketplace/statistics", {
      headers: authorization ? { authorization } : undefined,
    }),
  });

it("serves deployment aggregates only to the configured registry", async () => {
  vi.stubEnv("BRAINO_MARKETPLACE_REPORT_TOKEN", "");
  await expect(report()).rejects.toMatchObject({ status: 404 });
  vi.stubEnv("BRAINO_MARKETPLACE_REPORT_TOKEN", "report-token");
  await expect(report()).rejects.toMatchObject({ status: 401 });
  await expect(report("Bearer unauthorized")).rejects.toMatchObject({ status: 401 });
  expect(marketplaceStatisticsReport).not.toHaveBeenCalled();
  const totals = {
    source: "source",
    plugins: [{ pluginId: "notes", installs: 2, ratingCount: 1, starTotal: 3 }],
  };
  vi.mocked(marketplaceStatisticsReport).mockResolvedValueOnce(totals);
  const response = await report("Bearer report-token");
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(totals);
  vi.mocked(marketplaceStatisticsReport).mockRejectedValueOnce(Error("unavailable"));
  await expect(report("Bearer report-token")).rejects.toMatchObject({ status: 503 });
});
