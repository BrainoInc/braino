// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AgentSteps,
  AppConnections,
  CommunicationChoices,
  InviteAddresses,
  SetupStep,
} from "../index";
describe("shared setup", () => {
  it("keeps both agent steps visible while it waits for a note", () => {
    const html = renderToStaticMarkup(
      <AgentSteps
        view={{
          pending: "agent",
          workspaceHandle: "demo",
          personal: true,
          joinedAs: "creator",
          agentsChatsHandle: "demo-agents-chats",
        }}
        wait={<span>{"waiting"}</span>}
      />,
    );
    expect(html).toContain("Connect Braino to your agent");
    expect(html).toContain("Ask your agent to start using Braino");
    expect(html).toContain('href="/workspaces/demo/agent"');
    expect(html).toContain("demo-agents-chats");
    expect(html).toContain('aria-current="step"');
    expect(html).not.toContain("team");
  });
  it("offers a way forward with deferred connections and distinguishes failed imports", () => {
    const html = renderToStaticMarkup(
      <AppConnections
        apps={[
          { app: "GitHub", fills: ["Code", "Issues"], connected: false, way: { kind: "github" } },
          {
            app: "Notion",
            fills: ["Pages"],
            connected: true,
            status: "failed",
            way: { kind: "keys", collectionId: "sample", fields: [] },
          },
        ]}
        githubHref="/github"
        next={<button type="submit">{"next"}</button>}
      />,
    );
    expect(html).toContain('href="/github"');
    expect(html).toContain("1 app left");
    expect(html).toContain("Import failed");
    expect(html).toContain("next");
  });
  it("shares personal and team progress and multiple addresses", () => {
    expect(renderToStaticMarkup(<SetupStep step={4} personal />)).toContain("Step 4 of 4");
    expect(renderToStaticMarkup(<SetupStep step={4} personal={false} />)).toContain("Step 4 of 6");
    expect(renderToStaticMarkup(<InviteAddresses />).match(/type="email"/g)).toHaveLength(3);
  });
  it("offers common tools without a catalog, connections or preselected answers", async () => {
    const form = document.createElement("form");
    const root = createRoot(form);
    await act(async () => root.render(<CommunicationChoices />));
    const choices = [...form.querySelectorAll<HTMLInputElement>('input[name="communication"]')];
    expect(choices.map((c) => c.value)).toEqual(
      expect.arrayContaining([
        "Slack",
        "Microsoft Teams",
        "Fireflies",
        "Google Meet",
        "Zoom",
        "WhatsApp",
        "Discord",
        "Email",
        "Google Chat",
      ]),
    );
    const fireflies = choices.find((choice) => choice.value === "Fireflies");
    expect(fireflies?.closest("label")?.querySelector(".fireflies-logo")).toBeTruthy();
    expect(form.querySelector("a, input:checked, input[name=collection]")).toBeNull();
    expect(form.textContent).toContain("Not listed");
    const field = () => form.querySelector<HTMLInputElement>('input[name="other_tools"]');
    expect(field()).toBeNull();
    const other = form.querySelector<HTMLInputElement>('input[name="not_listed"]');
    if (!other) throw Error("Missing Not listed option");
    await act(async () => {
      choices.find((c) => c.value === "Slack")?.click();
      choices.find((c) => c.value === "Zoom")?.click();
      other.click();
    });
    expect(field()?.required).toBe(true);
    const custom = field();
    if (!custom) throw Error("Missing custom tools field");
    custom.value = "Signal, Mattermost";
    const body = new FormData(form);
    expect(body.getAll("communication")).toEqual(["Slack", "Zoom"]);
    expect(body.get("other_tools")).toBe("Signal, Mattermost");
    await act(async () => other.click());
    expect(new FormData(form).has("other_tools")).toBe(false);
    await act(async () => root.unmount());
  });
});
