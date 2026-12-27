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
