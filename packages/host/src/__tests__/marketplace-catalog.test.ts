import { createHash } from "node:crypto";
import type { PluginManifest } from "@braino/plugin-runtime";
import { expect, it } from "vitest";
import { verifyMarketplaceComponent } from "../marketplace-catalog.js";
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
