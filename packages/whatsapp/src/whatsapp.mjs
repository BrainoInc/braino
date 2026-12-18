// The only file that talks to WhatsApp. It links this computer to a WhatsApp
// account as a "linked device", the way WhatsApp Web does, using the Baileys
// library. WhatsApp does not offer this to other apps: see the README.

import { DisconnectReason, makeWASocket, useMultiFileAuthState } from "baileys";
import { ensurePrivateDirectory, sessionDirectory } from "./store.mjs";

// The library logs through pino; the daemon prints its own plain sentences.
const quiet = {
  level: "silent",
  child: () => quiet,
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
};

function statusCode(error) {
  return error?.output?.statusCode;
}

/**
 * Opens the WhatsApp connection and resolves once the account is linked and
 * online. `onQr` is called with each QR code while the account is not linked
 * yet. `onLoggedOut` is called if the phone later removes this linked device.
 */
export async function openWhatsApp({ home, onQr, onLoggedOut = () => {} }) {
  const directory = sessionDirectory(home);
  ensurePrivateDirectory(home);
  ensurePrivateDirectory(directory);
  const { state, saveCreds } = await useMultiFileAuthState(directory);
  const socket = makeWASocket({
    auth: state,
    logger: quiet,
    // The socket reconnects by itself after a dropped connection.
    autoConnect: false,
    // Only messages that arrive from now on: no chat history is requested.
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    // Leave the phone's notifications alone.
    markOnlineOnConnect: false,
  });
  socket.ev.on("creds.update", saveCreds);

  let opened = false;
  const online = new Promise((resolve, reject) => {
    socket.ev.on("connection.update", (update) => {
      if (update.qr) onQr(update.qr);
      if (update.connection === "open") {
        opened = true;
        resolve();
      }
      if (update.connection === "close") {
        const code = statusCode(update.lastDisconnect?.error);
        if (code === DisconnectReason.loggedOut) {
          if (opened) onLoggedOut();
          else reject(new LoggedOutError());
        } else if (code === DisconnectReason.connectionReplaced) {
          reject(new Error("Another copy of this daemon is using the same WhatsApp session."));
        }
      }
    });
  });
  // Together, so a refusal that arrives while connecting is not left unhandled.
  await Promise.all([socket.connect(), online]);

  return {
    name: socket.user?.name ?? "",
    /** Every group the account is in, as [{ id, name }], by name. */
    async groups() {
      const all = await socket.groupFetchAllParticipating();
      return Object.values(all)
        .map((group) => ({ id: group.id, name: group.subject || "Unnamed group" }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    onMessages(handler) {
      socket.ev.on("messages.upsert", handler);
    },
    close: () => socket.disconnect(),
    /** Removes this linked device from the WhatsApp account. */
    unlink: () => socket.logout(),
  };
}

export class LoggedOutError extends Error {
  constructor() {
    super("WhatsApp no longer accepts this session.");
    this.name = "LoggedOutError";
  }
}
