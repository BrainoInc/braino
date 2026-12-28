import { beforeEach, expect, it, vi } from "vitest";

// The member row memberSetup reads: an owner on the given onboarding step.
const row = { role: "owner", step: "apps" as string | null, enrolled: false, proposed: false };
const client = { query: vi.fn(async () => ({ rows: [row] })) };

vi.mock("@braino/db", () => ({
  withClient: vi.fn((run: (c: typeof client) => unknown) => run(client)),
}));
vi.mock("@braino/host", () => ({
  getSingleWorkspaceState: vi.fn(async () => ({
    initialized: true,
    workspace: { id: "workspace_1", handle: "acme" },
  })),
}));
vi.mock("@braino/host/model-plugins", () => ({
  getWorkspaceModelPluginReadiness: vi.fn(async () => ({ ready: true })),
}));
vi.mock("@braino/host/marketplace", () => ({ providersManaged: () => true }));
vi.mock("../agent-onboarding.server", () => ({ agentOnboarding: vi.fn(async () => null) }));
vi.mock("../current-user.server", () => ({
  getCurrentUser: vi.fn(async () => ({ id: "user_1", hasName: true, hasSecondFactor: true })),
}));
vi.mock("../model-setup.server", () => ({}));
vi.mock("../public-origin.server", () => ({ publicOrigin: () => "https://acme.braino.space" }));

import { pageAccess } from "../page-access.server";

const page = "https://acme.braino.space/collections/connect/collection_1?next=%2Fonboarding";
const redirectedTo = async (request: Request) => {
  try {
    await pageAccess(request);
    return null;
  } catch (thrown) {
    return (thrown as Response).headers.get("location");
  }
};

beforeEach(() => {
  row.step = "apps";
});

// Regression: the apps step links each app to this page, and the gate used to
// send the owner straight back to /onboarding.
it.each(["GET", "POST"])(
  "lets a %s to an app's connection page through the apps step",
  async (method) => {
    expect(await redirectedTo(new Request(page, { method }))).toBeNull();
    const access = await pageAccess(new Request(page, { method }));
    expect(access).toMatchObject({ isOwner: true, onboarding: true });
  },
);

it.each(["GET", "POST"])("still closes the page to a %s on another step", async (method) => {
  row.step = "uses";
  expect(await redirectedTo(new Request(page, { method }))).toBe("/onboarding");
});
