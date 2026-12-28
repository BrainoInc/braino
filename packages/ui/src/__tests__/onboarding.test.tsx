// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentSteps, AppConnections, CommunicationChoices, InviteAddresses } from "../index";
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
  it("explains Slack bot tokens only inside the manual Slack import form", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const imports = ["slack", "notion"].map((provider) => ({
      provider,
      app: provider === "slack" ? "Slack" : "Notion",
      fills: ["Messages"],
      connected: false,
      way: {
        kind: "keys" as const,
        collectionId: provider,
        fields: [{ name: "secret:credential", label: "Token", secret: true, required: true }],
      },
    }));
    await act(async () =>
      root.render(<AppConnections apps={imports} githubHref="/github" next={null} />),
    );
    try {
      const [slack, notion] = container.querySelectorAll("button");
      expect(container.querySelector("details")).toBeNull();
      await act(async () => slack.click());
      const hint = container.querySelector("details");
      expect(hint?.open).toBe(false);
      expect(hint?.querySelector("summary")?.textContent).toBe("How to get a Slack bot token");
      expect(hint?.querySelector("a")?.href).toBe("https://api.slack.com/apps");
      expect(hint?.querySelector("a")?.target).toBe("_blank");
      for (const term of [
        "OAuth & Permissions",
        "channels:read",
        "channels:history",
        "users:read",
        "Bot User OAuth Token",
        "xoxb-",
        "invite",
      ]) {
        expect(hint?.textContent).toContain(term);
      }
      expect(
        container.querySelector('input[type="password"][name="secret:credential"]'),
      ).not.toBeNull();
      await act(async () => notion.click());
      expect(container.querySelector("summary")?.textContent).toContain("Notion");
      expect(container.textContent).not.toContain("Slack bot token");
      await act(async () =>
        root.render(
          <AppConnections
            apps={[{ ...imports[0], way: { kind: "source", integration: "slack" } }]}
            githubHref="/github"
            next={null}
          />,
        ),
      );
      expect(container.textContent).toContain("A Slack admin or owner approves it.");
      expect(container.querySelector("details")).toBeNull();
    } finally {
      await act(async () => root.unmount());
    }
  });

  it.each([
    ["notion", "app.notion.com", "Content access"],
    ["google_drive", "console.cloud.google.com", "client_email"],
    ["braino.fireflies", "app.fireflies.ai", "Fireflies API"],
  ])(
    "shows credential instructions for %s from the connector identity",
    async (id, host, detail) => {
      const container = document.createElement("div");
      const root = createRoot(container);
      const plugin = id.startsWith("braino.");
      await act(async () =>
        root.render(
          <AppConnections
            apps={[
              {
                app: "Display name",
                connected: false,
                fills: ["Notes"],
                ...(!plugin ? { provider: id } : {}),
                way: {
                  kind: "keys",
                  collectionId: "test",
                  ...(plugin ? { pluginId: id } : {}),
                  fields: [{ name: "secret:key", label: "Key", secret: true, required: true }],
                },
              },
            ]}
            githubHref="/github"
            next={null}
          />,
        ),
      );
      try {
        await act(async () => container.querySelector("button")?.click());
        expect(container.querySelector("details a")?.getAttribute("href")).toContain(host);
        expect(container.querySelector("details")?.textContent).toContain(detail);
      } finally {
        await act(async () => root.unmount());
      }
    },
  );

  it("offers multiple invitation addresses", () => {
    expect(renderToStaticMarkup(<InviteAddresses />).match(/type="email"/g)).toHaveLength(3);
  });
  it("preselects only saved channels and restores other channel names", async () => {
    const form = document.createElement("form");
    const root = createRoot(form);
    await act(async () => root.render(<CommunicationChoices selected={["Slack", "Signal"]} />));
    const data = new FormData(form);
    expect(data.getAll("communication")).toEqual(["Slack"]);
    expect(data.get("other_tools")).toBe("Signal");
    await act(async () => root.unmount());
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
    for (const choice of choices)
      expect(
        choice.closest("label")?.querySelector('[aria-hidden="true"]'),
        choice.value,
      ).toBeTruthy();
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
