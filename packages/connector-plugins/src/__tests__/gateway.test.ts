import { expect, it, vi } from "vitest";
import { connectorPlugin } from "../index.js";
it.each([
  ["notion", { id: "N1" }, "https://api.notion.com/v1/users/me"],
  [
    "slack",
    { ok: true, team_id: "T1", team: "Test", url: "https://team.slack.com" },
    "https://slack.com/api/auth.test",
  ],
  [
    "google_drive",
    { user: { permissionId: "abc", emailAddress: "user@example.org" } },
    "https://www.googleapis.com/drive/v3/about",
  ],
] as const)(
  "keeps %s authorization at the gateway during verification and later reads",
  async (provider, identity, path) => {
    const credential = `brn_oauth_${provider}_${"a".repeat(43)}`;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(Response.json({ files: [], results: [], members: [], ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, channels: [] }));
    const { adapter } = connectorPlugin(provider);
    const source = await adapter.verify({ credential, fetcher });
    for await (const doc of adapter.documents({ credential, source, fetcher }))
      throw Error(doc.title);
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toBe(`https://plugins.braino.dev/v1/connections/${provider}/request`);
      expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
      expect(init.body).not.toContain(credential);
    }
    expect(JSON.parse(fetcher.mock.calls[0][1].body).url).toContain(path);
    expect(JSON.stringify(source)).not.toContain(credential);
  },
);
it("rejects a manually supplied placeholder before reaching Google", async () => {
  const fetcher = vi.fn();
  await expect(
    connectorPlugin("google_drive").adapter.verify({ credential: "gateway", fetcher }),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
