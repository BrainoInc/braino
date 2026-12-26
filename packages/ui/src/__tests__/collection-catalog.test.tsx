// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  type CatalogCollection,
  CollectionCatalog,
  CollectionPage,
  PublishCollection,
  previewCollection,
} from "../collection-catalog.js";
import { CollectionChoices } from "../workspace-setup.js";

/** A publisher's collection.json, without its listing. */
const listing = {
  id: "braino.meetings",
  name: "Fireflies",
  description: "Every recorded meeting.",
  publisher: "Braino",
  records: [{ name: "Meeting", nodeType: "reference", description: "One meeting." }],
};

const meetings: CatalogCollection = {
  id: "braino.meetings",
  name: "Fireflies",
  description: "Every recorded meeting, with who came and who owes what.",
  publisher: "Braino",
  support: "official",
  useCase: "Team communication and meetings",
  app: "Fireflies",
  keywords: ["calls", "standups", "meetings"],
  records: [
    { name: "Meeting", description: "One meeting." },
    { name: "Action item", description: "Who owes what." },
  ],
  policies: ["Link every action item to the meeting it came from."],
  map: [
    { from: "meeting", to: "Meeting" },
    { from: "action_item", to: "Action item" },
  ],
};
const ideas: CatalogCollection = {
  id: "braino.ideas",
  name: "Ideas",
  description: "Ideas from opportunity to experiment.",
  publisher: "Braino",
  support: "official",
  useCase: "Product ideas",
  keywords: ["product"],
  records: [{ name: "Idea", description: "The problem and the bet." }],
  policies: [],
  map: [],
};

const decision = (id: string, name: string): CatalogCollection => ({
  ...ideas,
  id,
  name,
  description: `Record ${name.toLowerCase()}.`,
  useCase: "Decisions",
  keywords: [],
});
const decisions = [
  decision("braino.architectural-decisions", "Architectural decisions"),
  decision("braino.product-decisions", "Product decisions"),
  decision("braino.design-decisions", "Design decisions"),
  decision("braino.security-decisions", "Security decisions"),
];

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function render(collections: CatalogCollection[]) {
  const root = document.createElement("div");
  await act(async () =>
    createRoot(root).render(
      <CollectionCatalog collections={collections} hrefFor={(c) => `/add/${c.id}`} />,
    ),
  );
  return root;
}

const headings = (root: HTMLElement) => [...root.querySelectorAll("h2")].map((h) => h.textContent);

it("lists collections under what they're for, in the order use cases go", async () => {
  const root = await render([ideas, ...decisions, meetings]);
  expect(headings(root)).toEqual(["Team communication and meetings", "Decisions", "Product ideas"]);
});

it("finds collections across every use case by the words people use", async () => {
  const root = await render([meetings, ideas, ...decisions]);
  await type(root.querySelector("input") as HTMLInputElement, "standups");
  expect(headings(root)).toEqual(["Team communication and meetings"]);
  expect(root.querySelector("a")?.getAttribute("href")).toBe("/add/braino.meetings");
  await type(root.querySelector("input") as HTMLInputElement, "security");
  expect(root.textContent).toContain("Security decisions");
  expect(root.textContent).not.toContain("Product decisions");
});

it("finds Fireflies by meetings and uses its mark on the card and detail page", async () => {
  const root = await render([meetings, ideas]);
  await type(root.querySelector("input") as HTMLInputElement, "meetings");
  const link = root.querySelector('a[href="/add/braino.meetings"]');
  expect(link?.textContent).toContain("Fireflies");
  expect(root.querySelector(".fireflies-logo")).toBeTruthy();
  expect(renderToStaticMarkup(<CollectionPage collection={meetings} />)).toContain(
    "fireflies-logo",
  );
});

it("lists every collection in each use case with one catalog-wide search", async () => {
  const root = await render(decisions);
  expect(root.querySelectorAll("a")).toHaveLength(decisions.length);
  expect(root.textContent).toContain("Security decisions");
  expect(root.textContent).not.toContain("Search 1 more");
});

async function setupChoices(checked: string[], collections = [meetings, ...decisions, ideas]) {
  const form = document.createElement("form");
  await act(async () =>
    createRoot(form).render(
      <CollectionChoices
        collections={collections}
        included={["Glossary"]}
        checked={checked}
        base="/add"
        submit={(label) => <button type="submit">{label}</button>}
      />,
    ),
  );
  return form;
}

it("shows all setup choices immediately, with recommended groups and rows first", async () => {
  const form = await setupChoices([ideas.id, decisions[3].id]);
  expect(form.textContent).toContain("Glossary");
  expect(form.querySelector("details")).toBeNull();
  expect(form.querySelector('input[type="search"]')).toBeNull();
  expect(form.textContent).not.toContain("Search more");
  expect(headings(form)).toEqual(["Product ideas", "Decisions", "Team communication and meetings"]);
  const boxes = [...form.querySelectorAll<HTMLInputElement>('input[name="collection"]')];
  expect(boxes.map((b) => b.value)).toEqual([
    ideas.id,
    decisions[3].id,
    ...decisions.slice(0, 3).map((d) => d.id),
    meetings.id,
  ]);
  expect(boxes.filter((b) => b.checked).map((b) => b.value)).toEqual([ideas.id, decisions[3].id]);
  expect(form.textContent).toContain("Recommended");
  await act(async () => boxes[0].click());
  await act(async () => boxes[5].click());
  expect(new FormData(form).getAll("collection")).toEqual([decisions[3].id, meetings.id]);
  expect(form.textContent).toContain("Add 2 collections");
  expect(form.textContent).toContain("You'll connect 1 app next.");
});

it("groups GitHub across use cases only in setup, with one connection and independent choices", async () => {
  const github: CatalogCollection[] = [
    {
      ...ideas,
      app: "GitHub",
      id: "braino.codebase",
      name: "GitHub codebase",
      useCase: "Version control",
    },
    {
      ...ideas,
      app: "GitHub",
      id: "braino.github-pull-requests",
      name: "GitHub pull requests",
      useCase: "Version control",
    },
    {
      ...ideas,
      app: "GitHub",
      id: "braino.github-issues",
      name: "GitHub issues",
      useCase: "Issue tracking",
    },
  ];
  const ids = github.map((c) => c.id);
  const other: CatalogCollection = { ...ideas, useCase: "Issue tracking", name: "Other issues" };
  const form = await setupChoices(ids, [other, ...github]);
  expect(headings(form)).toEqual(["GitHub", "Issue tracking"]);
  expect(form.querySelector("h2")?.closest("li")?.querySelectorAll("input:checked")).toHaveLength(
    3,
  );
  expect(form.querySelectorAll("input")).toHaveLength(4);
  expect(new FormData(form).getAll("collection")).toEqual(ids);
  expect(form.textContent).toContain("You'll connect 1 app next.");
  await act(async () =>
    form.querySelector<HTMLInputElement>('input[value="braino.github-issues"]')?.click(),
  );
  expect(new FormData(form).getAll("collection")).toEqual(ids.slice(0, 2));
  expect(form.textContent).toContain("2 of 3");
  expect(form.textContent).toContain("Add 2 collections");
  expect(headings(await render(github))).toEqual(
    expect.arrayContaining(["Version control", "Issue tracking"]),
  );
});

it("allows browsing all groups and continuing when nothing is suggested", async () => {
  const form = await setupChoices([]);
  expect(form.querySelector("details")).toBeNull();
  expect(form.querySelectorAll("input")).toHaveLength(6);
  expect(form.querySelector("input:checked")).toBeNull();
  expect(form.textContent).not.toContain("Recommended");
  expect(form.querySelector('button[type="submit"]')?.textContent).toBe("Continue");
});

it("lets people pick several to add, each checkbox named for the host's form", async () => {
  const picked: string[][] = [];
  function Picker() {
    const [selected, setSelected] = useState<string[]>([]);
    return (
      <CollectionCatalog
        collections={decisions}
        hrefFor={(c) => `/add/${c.id}`}
        selected={selected}
        onSelectedChange={(ids) => {
          picked.push(ids);
          setSelected(ids);
        }}
      />
    );
  }
  const root = document.createElement("div");
  await act(async () => createRoot(root).render(<Picker />));
  expect([...root.querySelectorAll("a, button")].map((e) => e.textContent)).not.toContain("Add");
  const boxes = () => [
    ...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name="collection"]'),
  ];
  await act(async () => boxes()[1]?.click());
  expect(picked.at(-1)).toEqual(["braino.product-decisions"]);
  expect(
    boxes()
      .filter((b) => b.checked)
      .map((b) => b.value),
  ).toEqual(["braino.product-decisions"]);
  // Its name still opens its page.
  expect(root.querySelector('a[href="/add/braino.product-decisions"]')?.textContent).toBe(
    "Product decisions",
  );
});

it("opens a collection's page from its row where nothing is picked", async () => {
  const root = await render([ideas]);
  expect(root.querySelector('input[type="checkbox"]')).toBeNull();
  expect(root.querySelector('a[href="/add/braino.ideas"]')?.textContent).toContain(
    "Ideas from opportunity",
  );
});

it("tells a publisher to name one use case", () => {
  expect(
    previewCollection(JSON.stringify({ ...listing, listing: { categories: ["Engineering"] } })),
  ).toMatch(/use case/);
  expect(
    previewCollection(JSON.stringify({ ...listing, listing: { categories: ["Meetings"] } })),
  ).toMatchObject({ useCase: "Team communication and meetings" });
});

it("shows what a collection keeps, how its app fills it and the policies its agents follow", () => {
  const html = renderToStaticMarkup(<CollectionPage collection={meetings} />);
  expect(html).toContain("What it keeps");
  expect(html).toContain("How Fireflies fills it");
  expect(html).toContain("action_item");
  expect(html).toContain("Link every action item to the meeting it came from.");
  expect(renderToStaticMarkup(<CollectionPage collection={ideas} />)).not.toContain("fills it");
});

it("previews a publisher's collection.json, or says why it isn't valid", async () => {
  const root = document.createElement("div");
  await act(async () =>
    createRoot(root).render(
      <PublishCollection
        submitHref="https://github.com/BrainoInc/marketplace/issues/new"
        guideHref="https://github.com/BrainoInc/marketplace#publish-a-collection"
        preview={(json) => (json.includes("Fireflies") ? meetings : "Collection name is required.")}
      />,
    ),
  );
  const area = root.querySelector("textarea") as HTMLTextAreaElement;
  const type = async (text: string) =>
    act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(area, text);
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("{}");
  expect(root.textContent).toContain("Collection name is required.");
  await type('{"name":"Fireflies"}');
  expect(root.textContent).toContain("How Fireflies fills it");
});
