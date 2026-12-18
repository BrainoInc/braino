import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentSteps, AppConnections, InviteAddresses, SetupStep } from "../index";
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
    expect(renderToStaticMarkup(<SetupStep step={4} personal={false} />)).toContain("Step 4 of 5");
    expect(renderToStaticMarkup(<InviteAddresses />).match(/type="email"/g)).toHaveLength(3);
  });
});
