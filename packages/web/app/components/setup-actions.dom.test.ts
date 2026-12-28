// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { setupMessage, setupSummaryMessage } from "../lib/agent-instructions";
import { ToolListPrompt } from "./setup-actions";

it("previews two sentences but copies the complete agent request and standing rules", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        createElement(ToolListPrompt, { workspace: "acme", personal: false, run: "local" }),
      ),
    );
    expect(container.textContent).toContain("anyone with access to Agents chats");
    expect(container.textContent).toContain("preferences and recent tasks…");
    expect(container.textContent).not.toContain("standing rules");
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Copy full prompt");
    await act(async () => button?.click());
    expect(write).toHaveBeenCalledWith(
      setupMessage("acme", null, "tools", setupSummaryMessage("acme")),
    );
    expect(write.mock.calls[0]?.[0]).toContain("standing rules for every chat");
    expect(write.mock.calls[0]?.[0]).toContain("approved_for_agents_chats");
  } finally {
    act(() => root.unmount());
    write.mockRestore();
    vi.unstubAllGlobals();
  }
});
