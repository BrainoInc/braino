// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ownerSetupMessage } from "../lib/agent-instructions";
import { ToolListPrompt } from "./setup-actions";

it.each(["local", "cloud", "personal"] as const)(
  "copies the full %s setup including the daily job, keeping the preview short",
  async (run) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(() =>
        root.render(createElement(ToolListPrompt, { workspace: "acme", personal: false, run })),
      );
      expect(container.textContent).toContain("anyone with access to Agents chats");
      expect(container.textContent).toContain("preferences and recent tasks…");
      expect(container.textContent).not.toContain("standing rules");
      const button = container.querySelector("button");
      expect(button?.textContent).toBe("Copy full prompt");
      await act(async () => button?.click());
      expect(write).toHaveBeenCalledWith(
        ownerSetupMessage("acme", run === "personal" ? "connector" : "tools"),
      );
      expect(write.mock.calls[0]?.[0]).toContain("standing rules for every chat");
      const message = write.mock.calls[0]?.[0];
      expect(message).toContain("approved_for_agents_chats");
      expect(message).toContain("ask separately whether to schedule");
      expect(message).toContain("If they agree and scheduled runs can read");
      expect(message).toContain("every day at 10pm");
      expect(message).toContain("local time");
      expect(message).toContain("reuse the existing task");
      expect(message).toContain("Skip days without new work");
      expect(message).toContain("keep the per-chat rules");
      expect(container.textContent).not.toContain("10pm");
    } finally {
      act(() => root.unmount());
      write.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);
