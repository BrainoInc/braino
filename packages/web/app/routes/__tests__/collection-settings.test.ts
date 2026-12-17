// A collection's settings page: its goal, visibility, handle and delete, with
// delete asking for the handle first. Ported from hosted Braino's
// packages/web/app/routes/__tests__/collection-settings.test.tsx; Open Braino's
// page has no policies link, perspectives or README badge, so those cases go.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouterProvider, createMemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

vi.mock("@braino/db", () => ({ withClient: vi.fn() }));

import CollectionSettings from "../$collectionHandle.settings";

type LoaderData = Parameters<typeof CollectionSettings>[0]["loaderData"];

function render(overrides: Partial<LoaderData> = {}, path = "/acme-ideas/settings"): string {
  const loaderData: LoaderData = {
    handle: "acme-ideas",
    collectionId: "collection_1",
    visibility: "private",
    goal: "Ideas worth keeping.",
    template: "ideas",
    ...overrides,
  };
  const router = createMemoryRouter(
    [{ path: "*", element: createElement(CollectionSettings, { loaderData }) }],
    { initialEntries: [path] },
  );
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

describe("/:collectionHandle/settings", () => {
  it("shows the goal, visibility, template and handle to change", () => {
    const html = render();
    expect(html).toContain("Ideas worth keeping.");
    expect(html).toContain('value="update-visibility"');
    expect(html).toMatch(/checked=""[^>]*value="private"/);
    expect(html).toContain(">ideas</span>");
    expect(html).toContain('name="collection_handle"');
    expect(html).toContain('value="acme-ideas"');
  });

  it("checks public for a public collection", () => {
    expect(render({ visibility: "public" })).toMatch(/checked=""[^>]*value="public"/);
  });

  it("asks for the handle before deleting", () => {
    expect(render()).not.toContain('name="confirm_handle"');
    expect(render()).toContain('href="/acme-ideas/settings?confirm=delete"');
    const confirming = render({}, "/acme-ideas/settings?confirm=delete");
    expect(confirming).toContain('name="confirm_handle"');
    expect(confirming).toContain('value="delete"');
  });
});
