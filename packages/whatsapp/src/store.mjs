// What the daemon keeps on this computer, all under ~/.braino/whatsapp and
// readable only by the user:
//   config.json   the webhook address and the ticked groups
//   outbox.json   messages from ticked groups still waiting to reach Braino
//   session/      the WhatsApp session keys (written by the WhatsApp library)

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function homeDirectory(env = process.env) {
  return env.BRAINO_WHATSAPP_HOME?.trim() || join(homedir(), ".braino", "whatsapp");
}

export function sessionDirectory(home) {
  return join(home, "session");
}

/** Whether a WhatsApp account has been linked on this computer. */
export function isLinked(home) {
  try {
    return Boolean(readJson(join(sessionDirectory(home), "creds.json"), null)?.me?.id);
  } catch {
    return false;
  }
}

export function ensurePrivateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function readJson(file, fallback) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
  return JSON.parse(text);
}

// Written beside the file and renamed over it, so a crash never leaves half a file.
function writePrivateJson(home, file, value) {
  ensurePrivateDirectory(home);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

export function readConfig(home) {
  const stored = readJson(join(home, "config.json"), {});
  const groups = {};
  if (stored.groups && typeof stored.groups === "object") {
    for (const [id, name] of Object.entries(stored.groups)) {
      if (typeof name === "string") groups[id] = name;
    }
  }
  return {
    webhookUrl: typeof stored.webhookUrl === "string" ? stored.webhookUrl : null,
    groups,
  };
}

export function writeConfig(home, config) {
  writePrivateJson(home, join(home, "config.json"), {
    webhookUrl: config.webhookUrl,
    groups: config.groups,
  });
}

/** Deliveries waiting for Braino, oldest first. They survive a restart. */
export function openOutbox(home) {
  const file = join(home, "outbox.json");
  const stored = readJson(file, []);
  let deliveries = Array.isArray(stored) ? stored : [];
  const save = () => writePrivateJson(home, file, deliveries);
  return {
    add(delivery) {
      if (deliveries.some((d) => d.idempotencyKey === delivery.idempotencyKey)) return;
      deliveries.push(delivery);
      save();
    },
    remove(idempotencyKey) {
      deliveries = deliveries.filter((d) => d.idempotencyKey !== idempotencyKey);
      save();
    },
    /** Drops what is waiting from groups that are no longer ticked. */
    keepGroups(groupIds) {
      const before = deliveries.length;
      deliveries = deliveries.filter((d) =>
        groupIds.some((id) => d.idempotencyKey.startsWith(`whatsapp:${id}:`)),
      );
      if (deliveries.length !== before) save();
    },
    pending() {
      return [...deliveries];
    },
  };
}

/** Removes the session keys and anything waiting; keeps nothing of WhatsApp's. */
export function forgetSession(home) {
  rmSync(sessionDirectory(home), { recursive: true, force: true });
  rmSync(join(home, "outbox.json"), { force: true });
}
