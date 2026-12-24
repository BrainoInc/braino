import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AppHeader,
  AppHeaderMobilePanel,
  BrainoMark,
  Card,
  PageMain,
  PluginManager,
  TimesEditionView,
  type UiLinkProps,
} from "../index";

function Link({ to, children, ...props }: UiLinkProps) {
  return (
    <a href={to} {...props}>
      {children}
    </a>
  );
}

describe("the shared Braino UI", () => {
  it("owns the application shell and responsive navigation", () => {
    const markup = renderToStaticMarkup(
      <AppHeader
        home={<a href="/">Home</a>}
        navigation={({ onNavigate }) => (
          <a href="/extensions" onClick={onNavigate}>
            Plugins
          </a>
        )}
        utilities={<button type="button">Theme</button>}
        menuLabel="Open navigation menu"
        navigationLabel="Navigation"
      />,
    );

    expect(markup).toContain("<header");
    expect(markup.match(/href="\/extensions"/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="Open navigation menu"');
    expect(markup).toContain('aria-expanded="false"');
  });

  it("keeps the bar's contents as wide as a wide page only when asked", () => {
    const bar = (contained: boolean) =>
      renderToStaticMarkup(
        <AppHeader
          home={<a href="/">Home</a>}
          menuLabel="Open navigation menu"
          navigationLabel="Navigation"
          contained={contained}
        />,
      );

    expect(bar(true)).toContain("mx-auto max-w-6xl");
    expect(bar(false)).not.toContain("max-w-6xl");
  });

  it("owns the common brand, card, and page-width primitives", () => {
    const markup = renderToStaticMarkup(
      <PageMain>
        <BrainoMark height={28} />
        <Card>Shared surface</Card>
      </PageMain>,
    );

    expect(markup).toContain("max-w-6xl");
    expect(markup).toContain("braino-mark");
    expect(markup).toContain("neu-surface");
  });

  it("keeps mobile navigation above page dialogs", () => {
    const markup = renderToStaticMarkup(
      <AppHeaderMobilePanel navigationLabel="Navigation">Links</AppHeaderMobilePanel>,
    );
    expect(markup).toContain("z-[130]");
    expect(markup).toContain('aria-label="Navigation"');
  });

  it("renders one provider-neutral plugin manager", () => {
    const markup = renderToStaticMarkup(
      <PluginManager
        LinkComponent={Link}
        title="Extensions"
        description="Install and manage plugins."
        viewsLabel="Extension views"
        views={[
          { label: "Browse", href: "/extensions", current: true },
          {
            label: "Installed",
            href: "/extensions?view=installed",
            current: false,
          },
        ]}
        groups={[
          {
            title: "Chat",
            plugins: [
              {
                id: "openai-chat",
                brand: "openai",
                name: "OpenAI Chat",
                description: "Use an OpenAI model.",
                capability: "Chat",
                status: "Available",
                href: "/extensions/openai-chat",
              },
            ],
          },
        ]}
        emptyLabel="No extensions are installed yet."
      />,
    );

    expect(markup).toContain("OpenAI Chat");
    expect(markup).toContain('href="/extensions/openai-chat"');
    expect(markup).toContain("OpenAI");
  });

  it("renders one newspaper front page for hosted and self-hosted Braino", () => {
    const markup = renderToStaticMarkup(
      <TimesEditionView
        LinkComponent={Link}
        title="The Meta-Braino Times"
        date="Tuesday, December 1, 2026"
        publicEdition={false}
        workspaceHandle="meta-braino"
        workspaceHref="/"
        startHref="/"
        stories={[
          {
            id: "decision_1",
            collectionHandle: "product",
            nodeType: "decision",
            headline: "One Times for Every Braino",
            takeaway: "Open Braino owns the edition used by every deployment.",
            url: "/product/decision_1",
            by: { username: "alex", name: "Alex", via: "Claude Code" },
          },
          {
            id: "rule_1",
            collectionHandle: "product",
            nodeType: "rule",
            headline: "Parity Becomes Product Law",
            takeaway: "Hosted and self-hosted surfaces stay identical.",
            url: "/product/rule_1",
            by: null,
          },
          {
            id: "idea_1",
            collectionHandle: "product",
            nodeType: "idea",
            headline: "A Third Story",
            takeaway: "The third story remains prominent.",
            url: "/product/idea_1",
            by: null,
          },
          {
            id: "reference_1",
            collectionHandle: "product",
            nodeType: "reference",
            headline: "A Brief Story",
            takeaway: "Brief takeaways stay hidden.",
            url: "/product/reference_1",
            by: null,
          },
        ]}
        numbers={{ queries: 4, writes: 3, imports: 2, agentPullRequests: 1, viaBraino: 1 }}
      />,
    );

    expect(markup).toContain("The Meta-Braino Times");
    expect(markup).toContain("One Times for Every Braino");
    expect(markup).toContain('By <a href="/users/alex">Alex</a> via Claude Code');
    expect(markup).toContain("In brief");
    expect(markup).toContain("4 queries · 3 writes · 2 imports · 1 agent pull request");
    expect(markup).toContain("The Meta-Braino Times is printed by Braino");
    expect(markup).not.toContain("Brief takeaways stay hidden");
  });
});
