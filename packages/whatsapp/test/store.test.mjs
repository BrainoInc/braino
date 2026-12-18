import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  forgetSession,
  homeDirectory,
  isLinked,
  openOutbox,
  readConfig,
  sessionDirectory,
  writeConfig,
} from "../src/store.mjs";

const fresh = () => join(mkdtempSync(join(tmpdir(), "braino-whatsapp-")), "home");
const mode = (path) => statSync(path).mode & 0o777;
const delivery = (group, id) => ({ idempotencyKey: `whatsapp:${group}:${id}`, body: {} });

describe("what the daemon keeps on this computer", () => {
  it("lives under ~/.braino/whatsapp unless told otherwise", () => {
    expect(homeDirectory({})).toMatch(/\.braino[\\/]whatsapp$/);
    expect(homeDirectory({ BRAINO_WHATSAPP_HOME: "/tmp/elsewhere" })).toBe("/tmp/elsewhere");
  });

  it("starts with no webhook and no ticked group", () => {
    expect(readConfig(fresh())).toEqual({ webhookUrl: null, groups: {} });
  });

  it.skipIf(process.platform === "win32")("keeps its files private to the user", () => {
    const home = fresh();
    writeConfig(home, { webhookUrl: "https://b.example/api/v1/webhooks/braino_wh_a", groups: {} });
    openOutbox(home).add(delivery("g@g.us", "1"));
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, "config.json"))).toBe(0o600);
    expect(mode(join(home, "outbox.json"))).toBe(0o600);
  });

  it("remembers the webhook and the ticked groups", () => {
    const home = fresh();
    const config = {
      webhookUrl: "https://b.example/api/v1/webhooks/braino_wh_a",
      groups: { "g@g.us": "Product team" },
    };
    writeConfig(home, config);
    expect(readConfig(home)).toEqual(config);
  });

  it("knows an account is linked only once WhatsApp has named it", () => {
    const home = fresh();
    expect(isLinked(home)).toBe(false);
    mkdirSync(sessionDirectory(home), { recursive: true });
    writeFileSync(join(sessionDirectory(home), "creds.json"), JSON.stringify({ noiseKey: {} }));
    expect(isLinked(home)).toBe(false);
    writeFileSync(
      join(sessionDirectory(home), "creds.json"),
      JSON.stringify({ me: { id: "2348000000000:1@s.whatsapp.net" } }),
    );
    expect(isLinked(home)).toBe(true);
  });
});

describe("the outbox", () => {
  it("keeps what is waiting across a restart, once each, oldest first", () => {
    const home = fresh();
    const outbox = openOutbox(home);
    outbox.add(delivery("g@g.us", "1"));
    outbox.add(delivery("g@g.us", "2"));
    outbox.add(delivery("g@g.us", "1"));
    expect(
      openOutbox(home)
        .pending()
        .map((d) => d.idempotencyKey),
    ).toEqual(["whatsapp:g@g.us:1", "whatsapp:g@g.us:2"]);
    outbox.remove("whatsapp:g@g.us:1");
    expect(
      openOutbox(home)
        .pending()
        .map((d) => d.idempotencyKey),
    ).toEqual(["whatsapp:g@g.us:2"]);
  });

  it("drops what is waiting from a group that is no longer ticked", () => {
    const home = fresh();
    const outbox = openOutbox(home);
    outbox.add(delivery("kept@g.us", "1"));
    outbox.add(delivery("dropped@g.us", "2"));
    outbox.keepGroups(["kept@g.us"]);
    expect(JSON.parse(readFileSync(join(home, "outbox.json"), "utf8"))).toEqual([
      delivery("kept@g.us", "1"),
    ]);
  });

  it("is removed with the session keys when the account is unlinked", () => {
    const home = fresh();
    mkdirSync(sessionDirectory(home), { recursive: true });
    writeFileSync(join(sessionDirectory(home), "creds.json"), JSON.stringify({ me: { id: "x" } }));
    openOutbox(home).add(delivery("g@g.us", "1"));
    forgetSession(home);
    expect(isLinked(home)).toBe(false);
    expect(openOutbox(home).pending()).toEqual([]);
  });
});
