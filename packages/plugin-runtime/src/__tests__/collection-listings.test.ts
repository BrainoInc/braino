import { describe, expect, it } from "vitest";
import { collectionUseCase, parseCollectionListing, parseConnectorRecord } from "../index.js";

const meetings = {
  id: "braino.meetings",
  name: "Meetings",
  description: "Every recorded meeting, with who came and who owes what.",
  publisher: "Braino",
  keywords: ["calls", "standups"],
  records: [
    { name: "Meeting", nodeType: "reference", kind: "meeting", description: "One meeting." },
    { name: "Action item", nodeType: "action", kind: "action_item", description: "Who owes what." },
  ],
  policies: ["Link every action item to the meeting it came from."],
  fillsFrom: {
    app: "Fireflies",
    pluginId: "braino.fireflies",
    map: { meeting: "Meeting", action_item: "Action item" },
  },
};

describe("parseCollectionListing", () => {
  it("keeps a listing's records, policies and map", () => {
    const listing = parseCollectionListing(meetings);
    expect(listing.id).toBe("braino.meetings");
    expect(listing.records.map((r) => [r.name, r.nodeType, r.kind])).toEqual([
      ["Meeting", "reference", "meeting"],
      ["Action item", "action", "action_item"],
    ]);
    expect(listing.fillsFrom?.map).toEqual({ meeting: "Meeting", action_item: "Action item" });
    expect(Object.isFrozen(listing.records)).toBe(true);
  });

  it("accepts a listing people and agents write, with nothing to fill it", () => {
    const { fillsFrom: _, ...written } = meetings;
    expect(parseCollectionListing(written).fillsFrom).toBeUndefined();
  });

  it("drops keys it doesn't know", () => {
    expect(parseCollectionListing({ ...meetings, extra: true })).not.toHaveProperty("extra");
  });

  it.each([
    [{ id: "Meetings" }, "Collection identifier must be lowercase and dot- or dash-separated."],
    [{ name: " " }, "Collection name is required."],
    [{ records: [] }, "A collection must keep at least one kind of record."],
    [
      { records: [meetings.records[0], meetings.records[0]] },
      "Collection record names must be unique.",
    ],
    [
      { records: [{ ...meetings.records[0], nodeType: "Meeting" }] },
      "Collection record Meeting has an invalid node type.",
    ],
    [
      {
        fillsFrom: { app: "Fireflies", pluginId: "braino.fireflies", map: { meeting: "Minutes" } },
      },
      "Collection map sends meeting to Minutes, which the collection doesn't keep.",
    ],
    [
      {
        fillsFrom: {
          app: "Fireflies",
          pluginId: "braino.fireflies",
          map: { "Bad Key": "Meeting" },
        },
      },
      "Collection map keys must be lowercase record types.",
    ],
    [
      { policies: ["x".repeat(501)] },
      "Collection policies must be plain text of at most 500 characters.",
    ],
  ])("refuses %j", (change, message) => {
    expect(() => parseCollectionListing({ ...meetings, ...change })).toThrow(message);
  });
});

describe("parseConnectorRecord", () => {
  it("keeps a typed record with its fields and links", () => {
    expect(
      parseConnectorRecord({
        type: "action_item",
        fields: { assignee: "grace@acme.com" },
        links: [{ relation: "derived_from", to: "meeting-1" }],
      }),
    ).toEqual({
      type: "action_item",
      fields: { assignee: "grace@acme.com" },
      links: [{ relation: "derived_from", to: "meeting-1" }],
    });
  });

  it.each([
    [{ type: "Action Item" }, "Document record type must be lowercase."],
    [{ type: "meeting", fields: [] }, "Document record fields must be an object."],
    [
      { type: "meeting", links: [{ relation: "derived_from" }] },
      "Document record links need a relation and a target.",
    ],
  ])("refuses %j", (record, message) => {
    expect(() => parseConnectorRecord(record)).toThrow(message);
  });
});

describe("collectionUseCase", () => {
  it("is the one use case a listing's categories name", () => {
    expect(collectionUseCase(["Team communication and meetings"])).toBe(
      "Team communication and meetings",
    );
    expect(collectionUseCase(["Version control"])).toBe("Version control");
  });

  it("keeps a listing published as chat or as meetings, now that they are one use case", () => {
    expect(collectionUseCase(["Team communication"])).toBe("Team communication and meetings");
    expect(collectionUseCase(["Meetings"])).toBe("Team communication and meetings");
    expect(collectionUseCase(["toString"])).toBeUndefined();
  });

  it("is nothing for a category that isn't a use case, or for more than one", () => {
    expect(collectionUseCase(["Engineering"])).toBeUndefined();
    expect(collectionUseCase([])).toBeUndefined();
    expect(collectionUseCase(["Meetings", "Decisions"])).toBeUndefined();
  });
});
