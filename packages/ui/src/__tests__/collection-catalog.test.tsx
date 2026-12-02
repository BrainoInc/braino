// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  type CatalogCollection,
  CollectionCatalog,
  CollectionPage,
  PublishCollection,
} from "../collection-catalog.js";

const meetings: CatalogCollection = {
  id: "braino.meetings",
  name: "Meetings",
  description: "Every recorded meeting, with who came and who owes what.",
  publisher: "Braino",
  support: "official",
  app: "Fireflies",
  keywords: ["calls", "standups"],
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
  keywords: ["product"],
  records: [{ name: "Idea", description: "The problem and the bet." }],
  policies: [],
  map: [],
};

it("finds collections by the words people use, and by whether an app fills them", async () => {
  const root = document.createElement("div");
  await act(async () =>
    createRoot(root).render(
      <CollectionCatalog collections={[meetings, ideas]} hrefFor={(c) => `/add/${c.id}`} />,
    ),
  );
  const input = root.querySelector("input") as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "standups");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(root.textContent).toContain("Meetings");
  expect(root.textContent).not.toContain("Ideas");
  expect(root.querySelector("a")?.getAttribute("href")).toBe("/add/braino.meetings");

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const written = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === "You write it",
  );
  await act(async () => written?.click());
  expect(root.textContent).toContain("Ideas");
  expect(root.textContent).not.toContain("Meetings");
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
        preview={(json) => (json.includes("Meetings") ? meetings : "Collection name is required.")}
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
  await type('{"name":"Meetings"}');
  expect(root.textContent).toContain("How Fireflies fills it");
});
