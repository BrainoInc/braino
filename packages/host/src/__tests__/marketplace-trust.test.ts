import { verify } from "sigstore";
import { afterEach, expect, it, vi } from "vitest";
import { marketplaceCatalog } from "../marketplace-catalog.js";

vi.mock("sigstore", () => ({ verify: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it("requires the independent marketplace's main-branch signer before accepting any listing", async () => {
  const fetchCatalog = vi.fn().mockImplementation(async () =>
    Response.json({
      payload: Buffer.from("[]").toString("base64"),
      bundle: { messageSignature: {} },
    }),
  );
  vi.stubGlobal("fetch", fetchCatalog);
  vi.mocked(verify).mockRejectedValueOnce(new Error("unexpected signing identity"));
  await expect(marketplaceCatalog()).rejects.toThrow(/signing identity/);
  expect(fetchCatalog).toHaveBeenCalledWith(
    "https://github.com/BrainoInc/marketplace/releases/download/catalog/catalog.json",
    expect.anything(),
  );
  expect(verify).toHaveBeenCalledWith(
    expect.anything(),
    Buffer.from("[]"),
    expect.objectContaining({
      certificateIdentityURI:
        "https://github.com/BrainoInc/marketplace/.github/workflows/publish.yml@refs/heads/main",
      certificateIssuer: "https://token.actions.githubusercontent.com",
    }),
  );
});
