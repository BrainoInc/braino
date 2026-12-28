import { expect, it, vi } from "vitest";

vi.mock("@braino/db", () => ({ withClient: vi.fn() }));
vi.mock("@braino/host", () => ({}));
vi.mock("@braino/host/model-plugins", () => ({}));
vi.mock("@braino/host/marketplace", () => ({ providersManaged: () => true }));
vi.mock("../agent-onboarding.server", () => ({ agentOnboarding: vi.fn() }));
vi.mock("../current-user.server", () => ({ getCurrentUser: vi.fn() }));
vi.mock("../model-setup.server", () => ({}));

import { requireSetup } from "../onboarding.server";

type Member = Parameters<typeof requireSetup>[0];
const owner = (step: Member["step"]): Member => ({
  owner: true,
  reader: false,
  step,
  agent: null,
  connection: undefined,
  workspaceHandle: "acme",
});
const blocked = (member: Member, path: string) => {
  try {
    requireSetup(member, true, path);
    return null;
  } catch (thrown) {
    return (thrown as Response).headers.get("location");
  }
};

// The agent page links to the GitHub page while the owner connects an agent:
// Braino opens a pull request with its hook from there.
it("opens the GitHub page from the connect step", () => {
  expect(blocked(owner("connect"), "/workspaces/acme/agent")).toBeNull();
  expect(blocked(owner("connect"), "/integrations/github-app")).toBeNull();
  expect(blocked(owner("connect"), "/integrations/github-app/own")).toBeNull();
});

it("keeps the rest of Braino closed during the connect step", () => {
  expect(blocked(owner("connect"), "/integrations")).toBe("/onboarding");
  expect(blocked(owner("connect"), "/collections")).toBe("/onboarding");
});

it("still keeps the GitHub page for the apps step among the later steps", () => {
  expect(blocked(owner("apps"), "/integrations/github-app")).toBeNull();
  expect(blocked(owner("uses"), "/integrations/github-app")).toBe("/onboarding");
});

// Each app that needs credentials is connected on its own page, which the apps
// step and the later Connect your apps page both link to.
it("opens an app's connection page from the apps step and no other", () => {
  expect(blocked(owner("apps"), "/collections/connect/collection_1")).toBeNull();
  expect(blocked(owner("uses"), "/collections/connect/collection_1")).toBe("/onboarding");
  expect(blocked(owner("apps"), "/collections/connect/collection_1/more")).toBe("/onboarding");
  expect(blocked(owner("apps"), "/collections/connect")).toBe("/onboarding");
});

it("opens an app's connection page for an owner still setting up an agent", () => {
  const member = { ...owner(null), agent: {} as NonNullable<Member["agent"]> };
  expect(blocked(member, "/collections/connect")).toBeNull();
  expect(blocked(member, "/collections/connect/collection_1")).toBeNull();
  expect(blocked({ ...member, owner: false }, "/collections/connect/collection_1")).toBe("/");
});
