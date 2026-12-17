import { afterEach, describe, expect, it, vi } from "vitest";
import { loader } from "./healthz.qdrant";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /healthz/qdrant", () => {
  it("answers 503 when Qdrant isn't configured", async () => {
    vi.stubEnv("QDRANT_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await loader();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
  });

  it("asks Qdrant's readyz with the configured key", async () => {
    vi.stubEnv("QDRANT_URL", "http://qdrant.internal:6333");
    vi.stubEnv("QDRANT_API_KEY", "secret");
    const fetch = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetch);
    const response = await loader();
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(
      "http://qdrant.internal:6333/readyz",
      expect.objectContaining({ headers: expect.objectContaining({ "api-key": "secret" }) }),
    );
  });

  it("keeps Qdrant's answer out of its own when Qdrant is down", async () => {
    vi.stubEnv("QDRANT_URL", "http://qdrant.internal:6333");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("details", { status: 500 })),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await loader();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false });
    expect(error).toHaveBeenCalledWith("[healthz/qdrant] Qdrant unavailable");
  });
});
