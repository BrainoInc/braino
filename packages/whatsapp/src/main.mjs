// `braino-whatsapp`: brings the WhatsApp groups you choose into a Braino
// collection, from a daemon on your own computer (Okiemute, 2026-12-18:
// product decision_01MA4K6CSZGHA369KE5VH9XKBK).
//
//   link      link a WhatsApp account by scanning a QR code with its phone
//   webhook   save the address of the Braino incoming webhook to deliver to
//   groups    list the account's groups and show which are ticked
//   sync      tick groups: their new messages go to Braino
//   unsync    untick groups
//   run       the daemon: deliver messages from ticked groups until stopped
//   unlink    remove the linked device and everything kept here
//
// Nothing is delivered until a group is ticked, and a message from any other
// chat never leaves this computer (./message.mjs). The WhatsApp session keys
// stay here too (./store.mjs).

import { createInterface } from "node:readline/promises";
import { createForwarder } from "./daemon.mjs";
import { deliver, parseWebhookUrl } from "./delivery.mjs";
import {
  forgetSession,
  homeDirectory,
  isLinked,
  openOutbox,
  readConfig,
  writeConfig,
} from "./store.mjs";

const USAGE = `Usage: braino-whatsapp <command>

  link               Link a WhatsApp account: scan a QR code with its phone.
  webhook            Save the Braino incoming webhook to deliver to.
  groups             List the account's groups and which ones sync.
  sync <group>...    Start syncing these groups, by name or id.
  unsync <group>...  Stop syncing these groups.
  run                Deliver new messages from synced groups. Leave it running.
  unlink             Remove the linked device and what is kept on this computer.`;

const NOTICE = `Before you link:

  This connects to WhatsApp the way WhatsApp Web does. WhatsApp's terms do not
  allow other apps to do that, and WhatsApp may ban an account that does.
  If you do not want to risk your own number, link a spare one that is only in
  the groups you want in Braino.

  A linked account receives every chat it is in. Only the groups you choose
  with "braino-whatsapp sync" are sent to Braino; the rest never leave this
  computer.`;

const SCAN = "On the phone: WhatsApp > Settings > Linked devices > Link a device, then scan:";

async function ask(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await readline.question(question);
  } finally {
    readline.close();
  }
}

async function defaultOpenWhatsApp(options) {
  const { openWhatsApp } = await import("./whatsapp.mjs");
  return openWhatsApp(options);
}

async function defaultShowQr(code, say) {
  const { default: qrcode } = await import("qrcode-terminal");
  qrcode.generate(code, { small: true }, (drawing) => say(drawing));
}

function untilInterrupted() {
  return new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
}

/** The groups each word names: by id, or by name whatever the capitals. */
function matchGroups(words, groups) {
  const found = [];
  const problems = [];
  for (const word of words) {
    const wanted = word.trim().toLowerCase();
    const matches = groups.filter(
      (group) => group.id.toLowerCase() === wanted || group.name.toLowerCase() === wanted,
    );
    if (matches.length === 1) found.push(matches[0]);
    else if (matches.length === 0) problems.push(`No group is called "${word}".`);
    else {
      problems.push(
        `${matches.length} groups are called "${word}". Use the id instead: ${matches.map((g) => g.id).join(", ")}`,
      );
    }
  }
  return { found, problems };
}

export async function main(argv, deps = {}) {
  const [command, ...rest] = argv;
  const say = deps.say ?? ((line) => console.log(line));
  const prompt = deps.prompt ?? ask;
  const open = deps.openWhatsApp ?? defaultOpenWhatsApp;
  const showQr = deps.showQr ?? defaultShowQr;
  const home = homeDirectory(deps.env ?? process.env);
  const env = deps.env ?? process.env;

  const notLinked = () => {
    say('No WhatsApp account is linked yet. Run "braino-whatsapp link" first.');
    return 1;
  };

  try {
    if (command === "link") {
      say(NOTICE);
      if (!rest.includes("--yes")) {
        const answer = await prompt('\nType "yes" to link: ');
        if (answer.trim().toLowerCase() !== "yes") {
          say("Nothing was linked.");
          return 1;
        }
      }
      const whatsapp = await open({
        home,
        onQr: (code) => {
          say(`\n${SCAN}\n`);
          return showQr(code, say);
        },
      });
      const groups = await whatsapp.groups();
      await whatsapp.close();
      say(
        `\nLinked${whatsapp.name ? ` as ${whatsapp.name}` : ""}. It is in ${groups.length} groups.`,
      );
      say('Nothing syncs yet. Next: "braino-whatsapp webhook", then "braino-whatsapp groups".');
      return 0;
    }

    if (command === "webhook") {
      const given =
        env.BRAINO_WHATSAPP_WEBHOOK ??
        (await prompt(
          "In Braino, add a Documents collection for the messages, then open Integrations\nand create an incoming webhook for it. Paste the webhook's address: ",
        ));
      const webhookUrl = parseWebhookUrl(given);
      if (webhookUrl instanceof Error) {
        say(webhookUrl.message);
        return 1;
      }
      writeConfig(home, { ...readConfig(home), webhookUrl });
      say("Saved. Messages from synced groups will go to that collection.");
      return 0;
    }

    if (command === "groups") {
      if (!isLinked(home)) return notLinked();
      const config = readConfig(home);
      const whatsapp = await open({ home, onQr: () => {} });
      const groups = await whatsapp.groups();
      await whatsapp.close();
      if (groups.length === 0) {
        say("This WhatsApp account is not in any group.");
        return 0;
      }
      for (const group of groups) {
        say(
          `${Object.hasOwn(config.groups, group.id) ? "[x]" : "[ ]"} ${group.name}  (${group.id})`,
        );
      }
      say('\n[x] syncs to Braino. Change it with "braino-whatsapp sync <group>" or "unsync".');
      return 0;
    }

    if (command === "sync") {
      if (rest.length === 0) {
        say(USAGE);
        return 1;
      }
      if (!isLinked(home)) return notLinked();
      const whatsapp = await open({ home, onQr: () => {} });
      const groups = await whatsapp.groups();
      await whatsapp.close();
      const { found, problems } = matchGroups(rest, groups);
      if (problems.length > 0) {
        for (const problem of problems) say(problem);
        return 1;
      }
      const config = readConfig(home);
      for (const group of found) config.groups[group.id] = group.name;
      writeConfig(home, config);
      say(`Syncing: ${found.map((group) => group.name).join(", ")}.`);
      say('New messages are delivered while "braino-whatsapp run" is running.');
      return 0;
    }

    if (command === "unsync") {
      if (rest.length === 0) {
        say(USAGE);
        return 1;
      }
      const config = readConfig(home);
      const ticked = Object.entries(config.groups).map(([id, name]) => ({ id, name }));
      const { found, problems } = matchGroups(rest, ticked);
      if (problems.length > 0) {
        for (const problem of problems) say(problem);
        return 1;
      }
      for (const group of found) delete config.groups[group.id];
      writeConfig(home, config);
      // What was still waiting from those groups is not delivered either.
      openOutbox(home).keepGroups(Object.keys(config.groups));
      say(`No longer syncing: ${found.map((group) => group.name).join(", ")}.`);
      say('Restart "braino-whatsapp run" if it is running.');
      return 0;
    }

    if (command === "run") {
      if (!isLinked(home)) return notLinked();
      const config = readConfig(home);
      if (!config.webhookUrl) {
        say('No Braino webhook is saved yet. Run "braino-whatsapp webhook" first.');
        return 1;
      }
      if (Object.keys(config.groups).length === 0) {
        say(
          'No group syncs yet. Run "braino-whatsapp groups", then "braino-whatsapp sync <group>".',
        );
        return 1;
      }
      let loggedOut = () => {};
      const removed = new Promise((resolve) => {
        loggedOut = resolve;
      });
      const whatsapp = await open({ home, onQr: () => {}, onLoggedOut: () => loggedOut() });
      // A group may have been renamed since it was ticked.
      const names = new Map((await whatsapp.groups()).map((group) => [group.id, group.name]));
      for (const id of Object.keys(config.groups)) {
        if (names.has(id)) config.groups[id] = names.get(id);
      }
      writeConfig(home, config);
      const forwarder = createForwarder({
        groups: config.groups,
        outbox: openOutbox(home),
        deliver: (delivery) =>
          deliver({ webhookUrl: config.webhookUrl, delivery, fetchImpl: deps.fetchImpl }),
        ownName: whatsapp.name,
        log: say,
      });
      whatsapp.onMessages((event) => {
        forwarder
          .receive(event)
          .catch((error) => say(`A message could not be kept: ${error.message}`));
      });
      say(
        `Syncing ${Object.values(config.groups).join(", ")} to Braino. Leave this running; Ctrl+C stops it.`,
      );
      await forwarder.flush();
      const stopped = (deps.untilStopped ?? untilInterrupted)();
      const reason = await Promise.race([
        stopped.then(() => "stopped"),
        removed.then(() => "removed"),
      ]);
      forwarder.stop();
      if (reason === "removed") {
        say('The phone removed this linked device. Run "braino-whatsapp link" to link it again.');
        return 1;
      }
      await whatsapp.close();
      say("Stopped.");
      return 0;
    }

    if (command === "unlink") {
      if (isLinked(home)) {
        try {
          const whatsapp = await open({ home, onQr: () => {} });
          await whatsapp.unlink();
        } catch {
          // WhatsApp already dropped the session: there is only this computer to clean.
        }
      }
      forgetSession(home);
      say("Unlinked. The session keys and anything waiting were removed from this computer.");
      say("Messages already in Braino stay there. Revoke the webhook in Braino if you are done.");
      return 0;
    }
  } catch (error) {
    if (error?.name === "LoggedOutError") {
      say('WhatsApp no longer accepts this session. Run "braino-whatsapp link" to link again.');
      return 1;
    }
    say(error instanceof Error ? error.message : String(error));
    return 1;
  }

  say(USAGE);
  return command === "help" || command === "--help" || command === "-h" ? 0 : 1;
}
