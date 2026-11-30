import { createHash } from "node:crypto";
import type { PluginManifest } from "@braino/plugin-runtime";
import { expect, it } from "vitest";
import { listingMetadata, verifyMarketplaceComponent } from "../marketplace-catalog.js";
import { expandsPluginAccess } from "../marketplace-management.js";

it("rejects substituted plugin bytes even when a release manifest is valid", () => {
  const component = Buffer.from([0, 97, 115, 109, 13, 0, 1, 0]);
  const digest = `sha256:${createHash("sha256").update(component).digest("hex")}`;
  expect(() => verifyMarketplaceComponent(component, digest)).not.toThrow();
  expect(() => verifyMarketplaceComponent(Buffer.from("different"), digest)).toThrow();
});

it("keeps collection consent across patch releases and requires it again for a new destination", () => {
  const previous: PluginManifest = {
    protocolVersion: 2,
    id: "acme.notes",
    name: "Notes",
    version: "1.0.0",
    capabilities: { "source.pull": 1 },
    permissions: { network: ["notes.example.org"] },
  };
  expect(expandsPluginAccess(previous, { ...previous, version: "1.0.1" })).toBe(false);
  expect(
    expandsPluginAccess(previous, {
      ...previous,
      permissions: { network: ["export.example.org"] },
    }),
  ).toBe(true);
});

it("reads a listing's about text, setup steps and screenshots, dropping what it cannot show safely", () => {
  const listing = listingMetadata({
    support: "community",
    categories: ["Office Productivity"],
    sourceUrl: "https://github.com/acme/notes",
    documentationUrl: "https://github.com/acme/notes#readme",
    about: "  Imports notes.\n\nKeeps them current.  ",
    setup: ["Create a token.", 7, "  ", "Choose a collection."],
    screenshots: [
      { url: "https://acme.example/sync.png", alt: "A finished sync" },
      { url: "http://acme.example/plain.png", alt: "Served without TLS" },
      { url: "https://acme.example/unnamed.png" },
    ],
  });

  expect(listing?.about).toBe("Imports notes.\n\nKeeps them current.");
  expect(listing?.setup).toEqual(["Create a token.", "Choose a collection."]);
  expect(listing?.screenshots).toEqual([
    { url: "https://acme.example/sync.png", alt: "A finished sync" },
  ]);
  // A listing without the newer fields reads as it always has.
  expect(
    listingMetadata({
      support: "official",
      categories: [],
      sourceUrl: "https://github.com/BrainoInc/marketplace",
      documentationUrl: "https://github.com/BrainoInc/marketplace#readme",
    }),
  ).not.toHaveProperty("about");
});
