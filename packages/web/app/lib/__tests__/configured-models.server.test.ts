import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyConfiguredModelsFromEnv: vi.fn(),
  configuredModels: vi.fn(),
}));

vi.mock("@braino/db", () => ({
  withClient: (callback: (client: object) => unknown) => callback({}),
}));
vi.mock("@braino/host", () => ({
  MODEL_SETTINGS: {
    "chat.complete": { plugin: "BRAINO_CHAT_PLUGIN", model: "BRAINO_CHAT_MODEL" },
    "embedding.embed": { plugin: "BRAINO_EMBEDDING_PLUGIN", model: "BRAINO_EMBEDDING_MODEL" },
  },
  applyConfiguredModelsFromEnv: mocks.applyConfiguredModelsFromEnv,
  configuredModels: mocks.configuredModels,
  configuredModelsLog: () => [],
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.resetModules();
  vi.useRealTimers();
});

describe("the models a deployment's environment sets", () => {
  it("names each with the settings that choose it", async () => {
    mocks.configuredModels.mockResolvedValue({
      chat: { capability: "chat.complete", pluginId: "braino.anthropic-chat", model: "sonnet" },
      embedding: null,
      problems: [],
    });
    const { managedModels } = await import("~/lib/configured-models.server");

    await expect(managedModels()).resolves.toEqual({
      chat: {
        pluginId: "braino.anthropic-chat",
        model: "sonnet",
        settings: { plugin: "BRAINO_CHAT_PLUGIN", model: "BRAINO_CHAT_MODEL" },
      },
      embedding: null,
    });
  });

  it("does not call a provider again on every page while one keeps failing", async () => {
    vi.useFakeTimers();
    mocks.applyConfiguredModelsFromEnv.mockResolvedValue({
      problems: [],
      outcomes: [{ capability: "chat.complete", outcome: "failed", reason: "refused" }],
    });
    const { applyManagedModels } = await import("~/lib/configured-models.server");

    await expect(applyManagedModels()).resolves.toBe(true);
    await expect(applyManagedModels()).resolves.toBe(false);
    expect(mocks.applyConfiguredModelsFromEnv).toHaveBeenCalledTimes(1);

    // An owner who asks, and the moment the workspace is created, do not wait.
    await expect(applyManagedModels({ now: true })).resolves.toBe(true);
    vi.advanceTimersByTime(31_000);
    await expect(applyManagedModels()).resolves.toBe(true);
    expect(mocks.applyConfiguredModelsFromEnv).toHaveBeenCalledTimes(3);
  });

  it("says it did not try when the environment names no model", async () => {
    mocks.applyConfiguredModelsFromEnv.mockResolvedValue({ problems: [], outcomes: [] });
    const { applyManagedModels } = await import("~/lib/configured-models.server");

    await expect(applyManagedModels()).resolves.toBe(false);
  });
});

describe("where a deployment is managed", () => {
  it("is the web address its environment gives, and nothing else", async () => {
    const { operatorUrl } = await import("~/lib/configured-models.server");

    expect(operatorUrl({ BRAINO_OPERATOR_URL: " https://console.example/instances/acme " })).toBe(
      "https://console.example/instances/acme",
    );
    expect(operatorUrl({})).toBeNull();
    expect(operatorUrl({ BRAINO_OPERATOR_URL: "" })).toBeNull();
    expect(operatorUrl({ BRAINO_OPERATOR_URL: "console.example" })).toBeNull();
    expect(operatorUrl({ BRAINO_OPERATOR_URL: "javascript:alert(1)" })).toBeNull();
  });
});
