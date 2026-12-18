import { describe, expect, it } from "vitest";
import { messageText, selectMessage } from "../src/message.mjs";

const GROUP = "120363000000000001@g.us";
const groups = { [GROUP]: "Product team" };

function message(overrides = {}) {
  return {
    key: {
      remoteJid: GROUP,
      id: "ABC123",
      fromMe: false,
      participant: "2348000000000@s.whatsapp.net",
    },
    pushName: "Ada",
    messageTimestamp: 1_797_000_000,
    message: { conversation: "Ship it on Friday." },
    ...overrides,
  };
}

describe("which WhatsApp messages may leave this computer", () => {
  it("keeps a text message from a ticked group", () => {
    expect(selectMessage(message(), groups)).toEqual({
      groupId: GROUP,
      groupName: "Product team",
      messageId: "ABC123",
      author: "Ada",
      text: "Ship it on Friday.",
      sentAt: new Date(1_797_000_000 * 1000).toISOString(),
    });
  });

  it("drops a message from a group that is not ticked", () => {
    const other = message({
      key: { remoteJid: "120363000000000002@g.us", id: "X", fromMe: false },
    });
    expect(selectMessage(other, groups)).toBeNull();
  });

  it("drops a one-to-one chat even when its id was put in the list", () => {
    const direct = "2348000000000@s.whatsapp.net";
    const chat = message({ key: { remoteJid: direct, id: "X", fromMe: false } });
    expect(selectMessage(chat, { ...groups, [direct]: "Ada" })).toBeNull();
  });

  it("drops status updates and messages with no words", () => {
    const status = message({ key: { remoteJid: "status@broadcast", id: "X", fromMe: false } });
    expect(selectMessage(status, groups)).toBeNull();
    expect(selectMessage(message({ message: { stickerMessage: {} } }), groups)).toBeNull();
    expect(
      selectMessage(message({ message: { reactionMessage: { text: "👍" } } }), groups),
    ).toBeNull();
    expect(selectMessage(message({ message: null }), groups)).toBeNull();
  });

  it("is not fooled by a group id that names an object property", () => {
    const chat = message({ key: { remoteJid: "constructor@g.us", id: "X", fromMe: false } });
    expect(selectMessage(chat, groups)).toBeNull();
  });

  it("never sends a member's phone number: an unnamed member is unknown", () => {
    const selected = selectMessage(message({ pushName: undefined }), groups);
    expect(selected?.author).toBe("Unknown member");
    expect(JSON.stringify(selected)).not.toContain("2348000000000");
  });

  it("names the account's own messages", () => {
    const own = message({ key: { remoteJid: GROUP, id: "Y", fromMe: true }, pushName: "" });
    expect(selectMessage(own, groups, { ownName: "Okiemute" })?.author).toBe("Okiemute");
    expect(selectMessage(own, groups)?.author).toBe("Me");
  });

  it("reads the time whether WhatsApp sends a number or a long integer", () => {
    const long = message({ messageTimestamp: { toNumber: () => 1_797_000_060 } });
    expect(selectMessage(long, groups)?.sentAt).toBe(new Date(1_797_000_060 * 1000).toISOString());
    const now = () => new Date("2026-12-18T10:00:00.000Z");
    expect(selectMessage(message({ messageTimestamp: undefined }), groups, { now })?.sentAt).toBe(
      "2026-12-18T10:00:00.000Z",
    );
  });
});

describe("the words of a message", () => {
  it("finds them in replies, captions and disappearing messages", () => {
    expect(messageText({ extendedTextMessage: { text: " A reply " } })).toBe("A reply");
    expect(messageText({ imageMessage: { caption: "The whiteboard" } })).toBe("The whiteboard");
    expect(
      messageText({
        ephemeralMessage: { message: { extendedTextMessage: { text: "Gone soon" } } },
      }),
    ).toBe("Gone soon");
    expect(
      messageText({
        documentWithCaptionMessage: { message: { documentMessage: { caption: "The contract" } } },
      }),
    ).toBe("The contract");
  });
});
