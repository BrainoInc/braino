import { beforeEach, describe, expect, it, vi } from "vitest";
import { mastheadUrl } from "~/lib/masthead.server";
import { loader } from "~/routes/masthead[.]png";

const key = "masthead-test-key-with-more-than-thirty-two-characters";

describe("/masthead.png", () => {
  beforeEach(() => vi.stubEnv("DOCO_ENCRYPTION_KEY", key));

  it("draws a sealed title as an immutable PNG", async () => {
    const response = await loader({
      request: new Request(mastheadUrl("https://braino.test", "The Acme Times", key)),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.subarray(1, 4).toString("ascii")).toBe("PNG");
  });

  it("refuses a title the installation did not seal", async () => {
    const response = await loader({
      request: new Request("https://braino.test/masthead.png?t=The+Acme+Times"),
    });
    expect(response.status).toBe(404);
  });
});
