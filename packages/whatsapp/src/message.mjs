// Decides which WhatsApp messages may leave this computer.
//
// A linked WhatsApp account receives every chat the account is in, so this is
// the boundary of security decision_01MA4K6S0C5TWND7AC3FB4AD1W: a message is
// kept only when it comes from a group the user ticked. Everything else returns
// null here and is neither stored nor sent.

const GROUP_SUFFIX = "@g.us";

// WhatsApp wraps a message in these when it disappears, is view-once, carries a
// document with a caption, or was edited. The text sits one level down.
const WRAPPERS = [
  "ephemeralMessage",
  "viewOnceMessage",
  "viewOnceMessageV2",
  "viewOnceMessageV2Extension",
  "documentWithCaptionMessage",
  "editedMessage",
];

const MAX_WRAPPER_DEPTH = 5;

export function isGroupId(id) {
  return typeof id === "string" && id.endsWith(GROUP_SUFFIX);
}

/** The words of a message, or "" when it has none (a sticker, a reaction, a call). */
export function messageText(content) {
  let current = content;
  for (let depth = 0; current && depth < MAX_WRAPPER_DEPTH; depth += 1) {
    const wrapper = WRAPPERS.find((name) => current[name]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  if (!current) return "";
  const text =
    current.conversation ??
    current.extendedTextMessage?.text ??
    current.imageMessage?.caption ??
    current.videoMessage?.caption ??
    current.documentMessage?.caption ??
    "";
  return typeof text === "string" ? text.trim() : "";
}

function sentAt(timestamp, now) {
  const seconds =
    typeof timestamp === "number"
      ? timestamp
      : typeof timestamp?.toNumber === "function"
        ? timestamp.toNumber()
        : Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString()
    : now().toISOString();
}

/**
 * The message as Braino will receive it, or null when it must stay here.
 * `groups` maps the id of each ticked group to its name.
 */
export function selectMessage(message, groups, { ownName = "", now = () => new Date() } = {}) {
  const groupId = message?.key?.remoteJid;
  if (!isGroupId(groupId)) return null;
  if (!Object.hasOwn(groups, groupId)) return null;
  const messageId = message.key.id;
  if (typeof messageId !== "string" || !messageId) return null;
  const text = messageText(message.message);
  if (!text) return null;
  // A member's phone number is not sent: only the name they show in WhatsApp.
  const author = message.key.fromMe
    ? ownName.trim() || "Me"
    : (typeof message.pushName === "string" && message.pushName.trim()) || "Unknown member";
  return {
    groupId,
    groupName: groups[groupId] || "WhatsApp group",
    messageId,
    author,
    text,
    sentAt: sentAt(message.messageTimestamp, now),
  };
}
