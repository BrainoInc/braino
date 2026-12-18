import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/main.mjs";
import { openOutbox, readConfig, sessionDirectory, writeConfig } from "../src/store.mjs";

const PRODUCT = { id: "120363000000000001@g.us", name: "Product team" };
const FAMILY = { id: "120363000000000002@g.us", name: "Family" };
const WEBHOOK = "https://braino.example/api/v1/webhooks/braino_wh_abc";

function setup({ linked = true, groups = [PRODUCT, FAMILY] } = {}) {
  const home = join(mkdtempSync(join(tmpdir(), "braino-whatsapp-")), "home");
  if (linked) {
    mkdirSync(sessionDirectory(home), { recursive: true });
    writeFileSync(join(sessionDirectory(home), "creds.json"), JSON.stringify({ me: { id: "me" } }));
  }
  const lines = [];
  const whatsapp = { opened: 0, closed: 0, unlinked: 0, handler: null, loggedOut: null };
  const deps = {
    env: { BRAINO_WHATSAPP_HOME: home },
    say: (line) => lines.push(line),
    prompt: async () => "",
    showQr: (code, say) => say(`QR:${code}`),
    openWhatsApp: async ({ onQr, onLoggedOut }) => {
      whatsapp.opened += 1;
      whatsapp.loggedOut = onLoggedOut;
      if (!linked) await onQr("code-1");
      return {
        name: "Okiemute",
        groups: async () => groups,
        onMessages: (handler) => {
          whatsapp.handler = handler;
        },
        close: async () => {
          whatsapp.closed += 1;
        },
        unlink: async () => {
          whatsapp.unlinked += 1;
        },
      };
    },
  };
  return { home, lines, whatsapp, deps, said: () => lines.join("\n") };
}

describe("braino-whatsapp link", () => {
  it("warns about WhatsApp's terms and links nothing without a yes", async () => {
    const t = setup({ linked: false });
    expect(await main(["link"], { ...t.deps, prompt: async () => "no" })).toBe(1);
    expect(t.said()).toContain("WhatsApp may ban an account");
    expect(t.said()).toContain("Nothing was linked.");
    expect(t.whatsapp.opened).toBe(0);
  });

  it("shows the QR code, links, and says nothing syncs yet", async () => {
    const t = setup({ linked: false });
    expect(await main(["link"], { ...t.deps, prompt: async () => " Yes " })).toBe(0);
    expect(t.said()).toContain("QR:code-1");
    expect(t.said()).toContain("Linked as Okiemute. It is in 2 groups.");
    expect(t.said()).toContain("Nothing syncs yet.");
    expect(readConfig(t.home).groups).toEqual({});
    expect(t.whatsapp.closed).toBe(1);
  });
});

describe("braino-whatsapp webhook", () => {
  it("saves a Braino incoming webhook and refuses anything else", async () => {
    const t = setup();
    expect(await main(["webhook"], { ...t.deps, prompt: async () => "https://example.com" })).toBe(
      1,
    );
    expect(readConfig(t.home).webhookUrl).toBeNull();
    expect(await main(["webhook"], { ...t.deps, prompt: async () => WEBHOOK })).toBe(0);
    expect(readConfig(t.home).webhookUrl).toBe(WEBHOOK);
    // The address is a secret: it is never printed back.
    expect(t.said()).not.toContain("braino_wh_abc");
  });
});

describe("choosing groups", () => {
  it("asks to link first", async () => {
    const t = setup({ linked: false });
    expect(await main(["groups"], t.deps)).toBe(1);
    expect(await main(["sync", "Family"], t.deps)).toBe(1);
    expect(t.whatsapp.opened).toBe(0);
  });

  it("ticks a group by name or id, lists it, and unticks it", async () => {
    const t = setup();
    expect(await main(["sync", "product TEAM"], t.deps)).toBe(0);
    expect(readConfig(t.home).groups).toEqual({ [PRODUCT.id]: "Product team" });

    expect(await main(["groups"], t.deps)).toBe(0);
    expect(t.said()).toContain(`[x] Product team  (${PRODUCT.id})`);
    expect(t.said()).toContain(`[ ] Family  (${FAMILY.id})`);

    openOutbox(t.home).add({ idempotencyKey: `whatsapp:${PRODUCT.id}:1`, body: {} });
    expect(await main(["unsync", PRODUCT.id], t.deps)).toBe(0);
    expect(readConfig(t.home).groups).toEqual({});
    expect(openOutbox(t.home).pending()).toEqual([]);
  });

  it("ticks nothing when a name is unknown or shared by two groups", async () => {
    const twin = { id: "120363000000000003@g.us", name: "Family" };
    const t = setup({ groups: [PRODUCT, FAMILY, twin] });
    expect(await main(["sync", "Product team", "Nope"], t.deps)).toBe(1);
    expect(await main(["sync", "Family"], t.deps)).toBe(1);
    expect(t.said()).toContain('No group is called "Nope".');
    expect(t.said()).toContain(`${FAMILY.id}, ${twin.id}`);
    expect(readConfig(t.home).groups).toEqual({});
  });
});

describe("braino-whatsapp run", () => {
  it("will not start without a webhook and a ticked group", async () => {
    const t = setup();
    expect(await main(["run"], t.deps)).toBe(1);
    expect(t.said()).toContain("braino-whatsapp webhook");
    writeConfig(t.home, { webhookUrl: WEBHOOK, groups: {} });
    expect(await main(["run"], t.deps)).toBe(1);
    expect(t.said()).toContain("braino-whatsapp sync <group>");
    expect(t.whatsapp.opened).toBe(0);
  });

  it("delivers what was waiting and each new message from a ticked group until stopped", async () => {
    const t = setup();
    writeConfig(t.home, { webhookUrl: WEBHOOK, groups: { [PRODUCT.id]: "Old name" } });
    openOutbox(t.home).add({ idempotencyKey: `whatsapp:${PRODUCT.id}:0`, body: { reason: "old" } });
    const posts = [];
    const fetchImpl = async (url, init) => {
      posts.push({ url, key: init.headers["idempotency-key"], body: JSON.parse(init.body) });
      return Response.json({ ok: true });
    };
    let stop = () => {};
    const untilStopped = () =>
      new Promise((resolve) => {
        stop = resolve;
      });

    const running = main(["run"], { ...t.deps, fetchImpl, untilStopped });
    await expect.poll(() => t.whatsapp.handler).toBeTruthy();
    await expect.poll(() => posts.length).toBe(1);
    t.whatsapp.handler({
      type: "notify",
      messages: [
        {
          key: { remoteJid: PRODUCT.id, id: "1", fromMe: false },
          pushName: "Ada",
          messageTimestamp: 1_797_000_000,
          message: { conversation: "Ship it on Friday." },
        },
        {
          key: { remoteJid: FAMILY.id, id: "2", fromMe: false },
          pushName: "Mum",
          messageTimestamp: 1_797_000_001,
          message: { conversation: "Dinner on Sunday?" },
        },
      ],
    });
    await expect.poll(() => posts.length).toBe(2);
    stop();
    expect(await running).toBe(0);

    expect(posts.map((post) => post.url)).toEqual([WEBHOOK, WEBHOOK]);
    expect(posts.map((post) => post.key)).toEqual([
      `whatsapp:${PRODUCT.id}:0`,
      `whatsapp:${PRODUCT.id}:1`,
    ]);
    // The group was renamed since it was ticked: Braino gets its name today.
    expect(posts[1].body.operations[0].body.whatsapp_group).toBe("Product team");
    expect(JSON.stringify(posts)).not.toContain("Dinner");
    expect(readConfig(t.home).groups).toEqual({ [PRODUCT.id]: "Product team" });
    expect(t.whatsapp.closed).toBe(1);
  });

  it("stops and says so when the phone removes the linked device", async () => {
    const t = setup();
    writeConfig(t.home, { webhookUrl: WEBHOOK, groups: { [PRODUCT.id]: "Product team" } });
    const running = main(["run"], { ...t.deps, untilStopped: () => new Promise(() => {}) });
    await expect.poll(() => t.whatsapp.handler).toBeTruthy();
    t.whatsapp.loggedOut();
    expect(await running).toBe(1);
    expect(t.said()).toContain("The phone removed this linked device.");
  });
});

describe("braino-whatsapp unlink", () => {
  it("removes the linked device and what was kept here, but not the choices", async () => {
    const t = setup();
    writeConfig(t.home, { webhookUrl: WEBHOOK, groups: { [PRODUCT.id]: "Product team" } });
    openOutbox(t.home).add({ idempotencyKey: `whatsapp:${PRODUCT.id}:1`, body: {} });
    expect(await main(["unlink"], t.deps)).toBe(0);
    expect(t.whatsapp.unlinked).toBe(1);
    expect(openOutbox(t.home).pending()).toEqual([]);
    expect(await main(["groups"], t.deps)).toBe(1);
  });
});

describe("anything else", () => {
  it("prints the usage", async () => {
    const t = setup();
    expect(await main([], t.deps)).toBe(1);
    expect(await main(["help"], t.deps)).toBe(0);
    expect(t.said()).toContain("Usage: braino-whatsapp <command>");
  });
});
