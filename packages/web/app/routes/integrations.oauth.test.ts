import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ connect: vi.fn(), sync: vi.fn(), user: vi.fn(), role: vi.fn() }));
vi.mock("@braino/db", () => ({ withClient: (op: (c: object) => unknown) => op({}) }));
vi.mock("@braino/host", () => ({
  getSingleWorkspaceState: async () => ({ initialized: true, workspace: { id: "ws" } }),
  getWorkspaceRole: mocks.role,
  connectConnector: mocks.connect,
  syncConnectorConnection: mocks.sync,
}));
vi.mock("~/lib/current-user.server", () => ({ getCurrentUser: mocks.user }));
vi.mock("~/lib/model-setup.server", () => ({
  pluginSecretsKey: () => "z".repeat(40),
  pluginHostConnection: () => ({}),
}));
import { beginOAuth } from "../lib/integration-oauth.server";
import { loader } from "./integrations.oauth";
const origin = "https://demo.braino.space";
const owner = { userId: "owner", workspaceId: "ws" };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ id: "owner", hasSecondFactor: true, hasName: true });
  mocks.role.mockResolvedValue("owner");
  mocks.connect.mockResolvedValue({ id: "connection" });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ provider: "slack", grant: `brn_oauth_slack_${"x".repeat(43)}` }),
      ),
  );
});
async function begin() {
  const form = new FormData();
  form.set("oauth", "slack");
  form.set("collectionId", "chosen");
  const request = new Request(`${origin}/onboarding`, { method: "POST", headers: { origin } });
  const result = beginOAuth(request, owner, form, {
    kind: "native",
    id: "slack",
    back: "/onboarding",
    collectionId: "chosen",
  });
  const url = new URL(result.headers.get("location") ?? "");
  expect(url.pathname).toBe("/v1/connections/slack/start");
  expect(result.headers.get("referrer-policy")).toBe("origin");
  const cookie = result.headers.get("set-cookie")?.split(";")[0] ?? "";
  const callback = new URL(`${origin}/integrations/oauth`);
  callback.searchParams.set("state", url.searchParams.get("state") ?? "");
  callback.searchParams.set("code", "once");
  return { callback, cookie };
}
it("returns the owner to the same onboarding step with the chosen collection connected", async () => {
  const { cookie, callback } = await begin();
  const response = await loader({ request: new Request(callback, { headers: { cookie } }) });
  expect(response.headers.get("location")).toBe("/onboarding");
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(mocks.connect).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      ...owner,
      collectionId: "chosen",
      credential: expect.stringMatching(/^brn_oauth_slack_/),
    }),
  );
  expect(mocks.sync).toHaveBeenCalledOnce();
});
it.each(["different user", "different browser", "expired", "bad state", "cancelled", "lost role"])(
  "rejects %s before redeeming the code",
  async (reason) => {
    const { cookie, callback } = await begin();
    if (reason === "different user")
      mocks.user.mockResolvedValue({ id: "other", hasSecondFactor: true, hasName: true });
    if (reason === "lost role") mocks.role.mockResolvedValue("viewer");
    if (reason === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 900000);
    if (reason === "bad state") callback.searchParams.set("state", "attacker");
    if (reason === "cancelled") callback.searchParams.set("error", "cancelled");
    const response = await loader({
      request: new Request(callback, {
        headers: { cookie: reason === "different browser" ? "" : cookie },
      }),
    }).catch((e) => e as Response);
    vi.restoreAllMocks();
    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  },
);
