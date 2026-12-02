import { describe, expect, it } from "vitest";
import { BUILT_IN_COLLECTIONS, collectionReleases } from "../collection-catalog.js";

const page = {
  support: "community",
  categories: ["Project Management"],
  sourceUrl: "https://github.com/kestrel/roadmap",
  documentationUrl: "https://github.com/kestrel/roadmap#readme",
};

const roadmap = {
  id: "kestrel.linear-roadmap",
  name: "Roadmap",
  description: "Projects and their issues, with status and owners.",
  publisher: "Kestrel",
  issuesUrl: "https://github.com/kestrel/roadmap/issues",
  records: [
    { name: "Project", nodeType: "intent", kind: "project", description: "A goal with a date." },
    { name: "Issue", nodeType: "action", kind: "issue", description: "Work toward it." },
  ],
  policies: ["Record why a project's target date moves."],
  fillsFrom: {
    app: "Linear",
    pluginId: "kestrel.linear-source",
    map: { project: "Project", issue: "Issue" },
  },
  listing: page,
};

describe("collectionReleases", () => {
  it("reads a reviewed collection with its page", () => {
    const [release] = collectionReleases([roadmap]);
    expect(release?.collection.id).toBe("kestrel.linear-roadmap");
    expect(release?.collection.fillsFrom?.pluginId).toBe("kestrel.linear-source");
    expect(release?.listing.support).toBe("community");
    expect(release?.issuesUrl).toBe("https://github.com/kestrel/roadmap/issues");
  });

  it("leaves out what this version can't keep, so a newer catalog still loads", () => {
    expect(
      collectionReleases([
        {
          ...roadmap,
          id: "kestrel.later",
          records: [{ ...roadmap.records[0], nodeType: "meeting" }],
        },
        { ...roadmap, id: "kestrel.unparsed", records: "Project" },
        { ...roadmap, id: "kestrel.unlisted", listing: undefined },
      ]),
    ).toEqual([]);
  });

  it("lets only Braino make a collection from one of its code templates", () => {
    expect(collectionReleases([{ ...roadmap, template: "github-issues" }])).toEqual([]);
    expect(
      collectionReleases([
        {
          ...roadmap,
          id: "braino.issues",
          publisher: "Braino",
          template: "github-issues",
          listing: {
            ...page,
            support: "official",
            sourceUrl: "https://github.com/BrainoInc/braino",
          },
        },
      ]),
    ).toHaveLength(1);
  });

  it("refuses a catalog that lists one collection twice", () => {
    expect(() => collectionReleases([roadmap, roadmap])).toThrow(/Duplicate/);
  });
});

describe("BUILT_IN_COLLECTIONS", () => {
  it("lists a collection for each of Braino's own templates people add", () => {
    const ids = BUILT_IN_COLLECTIONS.map((release) => release.collection.id);
    expect(ids).toEqual(expect.arrayContaining(["braino.slack", "braino.github-pull-requests"]));
    expect(new Set(ids).size).toBe(ids.length);
    for (const release of BUILT_IN_COLLECTIONS) {
      expect(release.collection.template).toBeTruthy();
      expect(release.listing.support).toBe("official");
    }
  });
});
