// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { type MarketplaceLabels, PluginMarketplace } from "../plugin-marketplace.js";

const labels: MarketplaceLabels = {
  unavailable: "The release catalog is unavailable.",
  install: "Install",
  update: "Update",
  uninstall: "Uninstall",
  save: "Save settings",
  collections: "Collections",
  choose: "Choose a collection",
  consent: "Allow this plugin to sync its records into the selected collection.",
  grant: "Allow and start sync",
  revoke: "Revoke",
  sync: "Sync now",
  destinations: "Network access",
  capabilities: "Capabilities",
  installed: "Installed",
  upgradeConsent: "Updating pauses existing collection grants.",
  empty: "No compatible extensions are available.",
  publisher: "Publisher",
  issues: "Issue tracker",
  version: "Version",
  success: "Changes saved.",
  failure: "The request failed.",
};

function listing(
  id: string,
  name: string,
  capability: "chat.complete" | "source.pull",
  listed: {
    support: "official" | "community" | "partner";
    categories: string[];
    featured: string[];
  },
) {
  return {
    id,
    name,
    description: `${name} for Braino.`,
    publisher: "Braino",
    issuesUrl: "https://example.test/issues",
    listing: {
      ...listed,
      sourceUrl: "https://example.test/source",
      documentationUrl: "https://example.test/docs",
    },
    availableVersion: "1.0.0",
    network: [`${id}.example.test`],
    capabilities: [capability],
    settings: [],
    secrets: [{ name: "token", label: `${name} token`, required: true }],
    releaseKey: null,
    expandedAccess: false,
    grants: [],
    configuration: {},
    statistics: null,
  };
}

const data = {
  catalogUnavailable: false,
  collections: [],
  plugins: [
    listing("braino.notion", "Notion importer", "source.pull", {
      support: "official",
      categories: ["Office Productivity"],
      featured: [],
    }),
    listing("braino.gemini-chat", "Gemini Chat", "chat.complete", {
      support: "official",
      categories: ["AI and LLM"],
      featured: ["noteworthy"],
    }),
    listing("acme.linear", "Linear issues", "source.pull", {
      support: "community",
      categories: ["Office Productivity"],
      featured: [],
    }),
  ],
};

function mount(node: React.ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(node));
  return { host, unmount: () => act(() => root.unmount()) };
}

const names = (host: Element) => [...host.querySelectorAll("h3")].map((h) => h.textContent);

function tick(host: Element, name: string) {
  const box = [...host.querySelectorAll("label")]
    .find((label) => label.textContent?.startsWith(name))
    ?.querySelector("input");
  if (!box) throw new Error(`No ${name} filter`);
  act(() => box.click());
}

it("uses the local Fireflies mark in the marketplace list and extension detail", () => {
  const plugin = listing("braino.fireflies", "Fireflies", "source.pull", {
    support: "official",
    categories: ["Meetings"],
    featured: [],
  });
  for (const selection of [{}, { initialPlugin: plugin.id }]) {
    const html = renderToStaticMarkup(
      <PluginMarketplace
        directoryOnly
        data={{ ...data, plugins: [plugin] }}
        labels={labels}
        initialView="discover"
        {...selection}
      />,
    );
    expect(html).toContain("fireflies-logo");
  }
});

it("lists every plugin as one card that links to its page", () => {
  const markup = renderToStaticMarkup(
    <PluginMarketplace directoryOnly data={data} labels={labels} initialView="discover" />,
  );

  expect(markup).toContain('href="?view=discover&amp;plugin=braino.notion"');
  expect(markup).toContain("Braino · Official");
  expect(markup).toContain('placeholder="Search extensions"');
  // A public directory has no workspace, so nothing is installed and nothing says so.
  expect(markup).not.toContain("Installed");
  expect(markup).not.toContain("Statistics unavailable");
});

it("offers only the filters that match a plugin, with how many each one matches", () => {
  const { host, unmount } = mount(
    <PluginMarketplace directoryOnly data={data} labels={labels} initialView="discover" />,
  );
  const filters = [...host.querySelectorAll("fieldset label")].map((label) => label.textContent);

  expect(filters).toEqual([
    "New and noteworthy1",
    "AI and LLM1",
    "Office Productivity2",
    "Official2",
    "Community1",
  ]);
  unmount();
});

it("narrows the catalog to plugins that match every group with a ticked filter", () => {
  const { host, unmount } = mount(
    <PluginMarketplace directoryOnly data={data} labels={labels} initialView="discover" />,
  );
  expect(names(host)).toEqual(["Notion importer", "Gemini Chat", "Linear issues"]);

  tick(host, "Office Productivity");
  expect(names(host)).toEqual(["Notion importer", "Linear issues"]);

  // Two ticks in one group widen it; a tick in another group narrows the result.
  tick(host, "AI and LLM");
  expect(names(host)).toEqual(["Notion importer", "Gemini Chat", "Linear issues"]);
  tick(host, "Community");
  expect(names(host)).toEqual(["Linear issues"]);

  const clear = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Clear filters",
  );
  act(() => clear?.click());
  expect(names(host)).toHaveLength(3);
  unmount();
});

it("shows the access a plugin declares before anyone installs it", () => {
  const markup = renderToStaticMarkup(
    <PluginMarketplace
      directoryOnly
      data={data}
      labels={labels}
      initialView="discover"
      initialPlugin="braino.notion"
    />,
  );

  expect(markup).toContain("braino.notion.example.test");
  expect(markup).toContain("source.pull");
  expect(markup).toContain("Notion importer token");
  expect(markup).toContain('href="/extensions/marketplace?view=discover&amp;plugin=braino.notion"');
  expect(markup).toContain('href="https://example.test/docs"');
  expect(markup).toContain("Statistics unavailable");
  // The way back to the catalog.
  expect(markup).toContain('href="?view=discover"');
});

it("keeps every workspace action on an installed plugin's page", () => {
  const [notion] = data.plugins;
  const markup = renderToStaticMarkup(
    <PluginMarketplace
      data={{
        catalogUnavailable: false,
        collections: [
          { id: "c1", handle: "handbook" },
          { id: "c2", handle: "roadmap" },
        ],
        plugins: [
          {
            ...notion,
            installationId: "i1",
            version: "1.0.0",
            releaseKey: "r1",
            grantKey: "g1",
            grants: ["c1"],
            statistics: { scope: "deployment", installs: 3, average: 4.5, ratingCount: 2 },
          },
        ],
      }}
      labels={labels}
      initialView="installed"
      initialPlugin="braino.notion"
    />,
  );

  for (const intent of ["install", "rate", "configure", "sync", "revoke", "grant", "uninstall"])
    expect(markup).toMatch(new RegExp(`<button [^>]*value="${intent}"[^>]*name="intent"`));
  expect(markup).toContain("handbook");
  expect(markup).toContain("4.5/5");
  expect(markup).toContain("Installed (1)");
  expect(markup).toContain("Braino · Official · Installed");
});

it("tells a plugin's story before its permissions: what it does, then how to set it up", () => {
  const [notion] = data.plugins;
  const markup = renderToStaticMarkup(
    <PluginMarketplace
      directoryOnly
      data={{
        ...data,
        plugins: [
          {
            ...notion,
            listing: {
              ...notion.listing,
              about: "Imports the pages you share.\n\nKeeps each record current.",
              setup: ["Create an integration.", "Choose a collection."],
              screenshots: [{ url: "https://example.test/sync.png", alt: "A finished sync" }],
            },
          },
        ],
      }}
      labels={labels}
      initialView="discover"
      initialPlugin="braino.notion"
    />,
  );

  expect(markup).toContain("<p>Imports the pages you share.</p><p>Keeps each record current.</p>");
  expect(markup).toMatch(/<ol[^>]*>.*Create an integration\..*Choose a collection\..*<\/ol>/);
  expect(markup).toContain('alt="A finished sync"');
  expect(markup.indexOf("Imports the pages you share.")).toBeLessThan(
    markup.indexOf("Network access"),
  );
});

const slack = {
  ...listing("braino.slack", "Slack", "source.pull", {
    support: "official",
    categories: ["Team Chat"],
    featured: [],
  }),
  capabilities: ["team_chat.connect"],
  network: [],
  secrets: [],
  builtIn: true,
  workspacePath: "/extensions/slack",
};

it("lists a built-in plugin beside the catalog and sends its reader to where a workspace sets it up", () => {
  const catalog = renderToStaticMarkup(
    <PluginMarketplace
      directoryOnly
      data={{ ...data, plugins: [...data.plugins, slack] }}
      labels={labels}
      initialView="discover"
    />,
  );
  expect(catalog).toContain("Built in");
  expect(catalog).toContain("Team chat");

  const page = renderToStaticMarkup(
    <PluginMarketplace
      directoryOnly
      data={{ ...data, plugins: [slack] }}
      labels={labels}
      initialView="discover"
      initialPlugin="braino.slack"
    />,
  );
  expect(page).toContain('href="/extensions/slack"');
  expect(page).toContain("Open in workspace");
  // It has no release, so there are no permissions or statistics to show for one.
  expect(page).not.toContain("Documentation");
  expect(page).toContain("Source repository");
  expect(page).not.toContain("Network access");
  expect(page).not.toContain("Statistics unavailable");
});

it("lets a directory that knows the reader's workspace link straight into it", () => {
  const markup = renderToStaticMarkup(
    <PluginMarketplace
      directoryOnly
      directoryAction={(plugin) => <a href={`https://acme.test/install/${plugin.id}`}>Install</a>}
      data={data}
      labels={labels}
      initialView="discover"
      initialPlugin="braino.notion"
    />,
  );

  expect(markup).toContain('href="https://acme.test/install/braino.notion"');
  expect(markup).not.toContain('href="/extensions/marketplace');
});

it("says nothing about installs or ratings until a plugin has some", () => {
  const [notion, gemini] = data.plugins;
  const counted = (installs: number, ratingCount: number) => ({
    scope: "marketplace" as const,
    installs,
    ratingCount,
    average: ratingCount ? 4.5 : null,
  });
  const plugins = [
    { ...notion, statistics: counted(0, 0) },
    { ...gemini, statistics: counted(12, 0) },
  ];
  const page = (id: string) =>
    renderToStaticMarkup(
      <PluginMarketplace
        directoryOnly
        data={{ ...data, plugins }}
        labels={labels}
        initialView="discover"
        initialPlugin={id}
      />,
    );

  const { host, unmount } = mount(
    <PluginMarketplace
      directoryOnly
      data={{ ...data, plugins }}
      labels={labels}
      initialView="discover"
    />,
  );
  const [untried, tried] = [...host.querySelectorAll("h3")].map(
    (title) => title.parentElement?.parentElement?.textContent ?? "",
  );
  expect(untried).not.toContain("Workspace installs");
  expect(tried).toContain("Workspace installs 12");
  unmount();

  // A plugin nobody has installed yet shows no empty scoreboard, and is not mistaken
  // for one whose statistics could not be read.
  expect(page("braino.notion")).not.toContain("Workspace installs");
  expect(page("braino.notion")).not.toContain("No ratings yet");
  expect(page("braino.notion")).not.toContain("Statistics unavailable");
  // One with installs and no ratings still says so.
  expect(page("braino.gemini-chat")).toContain("Workspace installs");
  expect(page("braino.gemini-chat")).toContain("No ratings yet");
});

it("sends a workspace that chooses its providers in settings there, instead of offering Make active", () => {
  const chat = data.plugins.find((plugin) => plugin.capabilities.includes("chat.complete"));
  if (!chat) throw new Error("Expected a chat plugin in the fixture.");
  const installed = {
    catalogUnavailable: false,
    collections: [],
    plugins: [
      { ...chat, installationId: "i2", version: "1.0.0", releaseKey: "r2", verified: true },
    ],
  };
  const page = { labels, initialView: "installed" as const, initialPlugin: chat.id };

  const alone = renderToStaticMarkup(<PluginMarketplace data={installed} {...page} />);
  const withSettings = renderToStaticMarkup(
    <PluginMarketplace
      data={installed}
      {...page}
      defaultsPath={(plugin) => `/admin/defaults/chat?provider=${plugin.id}`}
    />,
  );

  expect(alone).toMatch(/<button [^>]*value="activate"/);
  expect(withSettings).not.toMatch(/value="activate"/);
  expect(withSettings).toContain(`href="/admin/defaults/chat?provider=${chat.id}"`);
});

it("shows an instance one view alone, with no store tabs, and leads an extension back where the host says", () => {
  const first = data.plugins.find((plugin) => !plugin.installationId && !plugin.builtIn);
  if (!first) throw new Error("Expected a plugin in the fixture.");
  const listed = { ...first, releaseKey: "release-1" };
  const markup = renderToStaticMarkup(
    <PluginMarketplace
      hideViews
      data={{ ...data, plugins: [listed] }}
      labels={labels}
      initialView="discover"
      initialPlugin={listed.id}
      backLink={{ to: "https://marketplace.braino.dev/", label: "Extension marketplace" }}
    />,
  );
  expect(markup).not.toContain('aria-label="Extension views"');
  expect(markup).toMatch(
    /href="https:\/\/marketplace\.braino\.dev\/"[^>]*>.*Extension marketplace/,
  );
  // Installing still takes the owner's review: the release key travels in a form.
  expect(markup).toContain(`name="releaseKey" value="${listed.releaseKey}"`);
  expect(markup).toMatch(/<button [^>]*value="install"/);
});

function installedPlugin(id: string, secret = true) {
  const plugin = {
    ...listing(id, "Display name", "source.pull", {
      support: "official",
      categories: [],
      featured: [],
    }),
    installationId: "i1",
    version: "1.0.0",
    releaseKey: "r1",
    settings: [{ name: "site", label: "Site", required: true }],
    secrets: secret ? [{ name: "api_key", label: "Key", required: true }] : [],
  };
  return renderToStaticMarkup(
    <PluginMarketplace
      labels={labels}
      data={{ ...data, plugins: [plugin] }}
      initialView="installed"
      initialPlugin={id}
    />,
  );
}

it.each([
  ["braino.linear", "linear.app/settings/account/security", "Read"],
  ["braino.confluence", "id.atlassian.com", "without scopes"],
  ["braino.jira", "id.atlassian.com", "without scopes"],
  ["braino.github-source", "github.com/settings", "Discussions"],
  ["braino.notion", "app.notion.com", "Content access"],
  ["braino.fireflies", "app.fireflies.ai", "Fireflies API"],
  ["braino.openai-chat", "platform.openai.com", "OpenAI"],
  ["braino.openai-embedding", "platform.openai.com", "OpenAI"],
  ["braino.anthropic-chat", "platform.claude.com", "Anthropic"],
  ["braino.gemini-chat", "aistudio.google.com", "Gemini"],
  ["braino.voyage-embedding", "voyageai.com", "Voyage"],
  ["braino.resend", "resend.com", "Sending access"],
  ["braino.openai-compatible-chat", "console.groq.com", "OpenRouter"],
])("provides one collapsed guide for %s in extension settings", (id, host, detail) => {
  const html = installedPlugin(id);
  expect(html).toContain('name="secret:api_key"');
  expect(html.match(/<summary[^>]*>How to get/g)).toHaveLength(1);
  expect(html).toContain(host);
  expect(html).toContain(detail);
});

it("explains the scope of Fireflies imports and how to authenticate an internal Notion connection", () => {
  expect(installedPlugin("braino.fireflies")).toContain("every meeting");
  expect(installedPlugin("braino.notion")).toContain("choose API token");
});

it("does not suggest copying keys for settings-only forms or gateway credentials", () => {
  for (const id of ["braino.github", "braino.slack", "braino.smtp", "braino.ollama-chat"]) {
    expect(installedPlugin(id)).not.toContain("How to get");
  }
  expect(installedPlugin("braino.linear", false)).not.toContain("How to get");
  expect(installedPlugin("acme.linear")).not.toContain("linear.app/settings");
});
