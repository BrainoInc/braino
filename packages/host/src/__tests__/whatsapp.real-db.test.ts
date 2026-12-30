import { createHmac } from "node:crypto";
import type { PoolClient } from "@braino/db";
import type { PluginEvent, PluginManifest } from "@braino/plugin-runtime";
import { parsePluginManifest } from "@braino/plugin-runtime";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { acceptWorkspaceInvitation, createWorkspaceInvitation } from "../account-links.js";
import { resolveWorkspaceTeamChatPlugin } from "../plugin-team-chat.js";
import { initializeSingleWorkspace } from "../single-workspace.js";
import {
  createTeamChatLinkCode,
  enqueueTeamChatEvents,
  listTeamChatIdentities,
  processNextTeamChatEvent,
  removeTeamChatIdentities,
  teamChatLinkCodeIn,
} from "../team-chat-events.js";
import {
  WHATSAPP_PLUGIN_ID,
  disconnectWhatsApp,
  getWhatsAppState,
  refreshWhatsAppPairing,
  resolveWorkspaceWhatsAppPlugin,
  startWhatsAppPairing,
} from "../whatsapp.js";

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;
const encryptionKey = "k".repeat(48);
const gatewayUrl = "https://plugins.braino.dev";
const host = { url: "http://plugin-host", apiToken: "token", timeoutMs: 1_000 };
const GROUP = "120363000000000001@g.us";

// The manifest plugins/whatsapp ships: no team_chat.connect, so the workspace's
// Slack-like team chat is never mistaken for it.
const manifest: PluginManifest = parsePluginManifest({
  protocolVersion: 2,
  id: WHATSAPP_PLUGIN_ID,
  name: "Señor Braino for WhatsApp",
  version: "0.1.0",
  capabilities: { "event.receive": 1, "team_chat.send": 1 },
  permissions: { network: ["*.braino.dev"] },
  configurationSchema: {
    type: "object",
    properties: {
      gateway_url: { type: "string", title: "Braino plugin gateway" },
      installation_id: { type: "string", title: "Gateway installation" },
      group_name: { type: "string", title: "WhatsApp group" },
    },
    required: ["gateway_url", "installation_id"],
    additionalProperties: false,
  },
  secretSchema: {
    type: "object",
    properties: { gateway_secret: { type: "string", title: "Scoped gateway credential" } },
    required: ["gateway_secret"],
    additionalProperties: false,
  },
});
const component = new TextEncoder().encode("whatsapp component");

async function workspace() {
  const setup = await initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  const invitation = await createWorkspaceInvitation(client(), {
    workspaceId: setup.workspace.id,
    actorId: setup.owner.id,
    email: "reader@example.com",
    role: "reader",
    writeTypes: [],
  });
  const accepted = await acceptWorkspaceInvitation(client(), {
    token: invitation.token,
    username: "reader",
    name: "Ada Reader",
    passwordHash: "scrypt$salt$key",
  });
  return { ...setup, reader: accepted.user };
}

/** A stand-in for the gateway: one pairing, linked once `linked` is set. */
function gateway() {
  const state = { linked: false, calls: [] as { url: string; body: string; signed: boolean }[] };
  const secret = "gateway-secret";
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? "");
    const supplied = new Headers(init?.headers).get("x-braino-gateway-signature");
    const expected = `v0=${createHmac("sha256", secret).update(body).digest("hex")}`;
    state.calls.push({ url: String(url), body, signed: supplied === expected });
    if (String(url).endsWith("/v1/providers/whatsapp/pairings")) {
      return Response.json(
        {
          pairingId: "pairing_1",
          gatewaySecret: secret,
          code: "BRAINO-ABCDE-FGHJK",
          number: "2348000000000",
          expiresAt: "2099-01-01T00:30:00.000Z",
        },
        { status: 201 },
      );
    }
    if (String(url).endsWith("/pairings/pairing_1")) {
      return Response.json(
        state.linked
          ? { status: "linked", installationId: "installation_abc", groupName: "Acme founders" }
          : { status: "pending" },
      );
    }
    return Response.json({ ok: true });
  });
  return { state, fetcher: fetcher as unknown as typeof fetch };
}

async function connected() {
  const setup = await workspace();
  const fake = gateway();
  await startWhatsAppPairing(client(), {
    workspaceId: setup.workspace.id,
    userId: setup.owner.id,
    instanceUrl: "https://acme.example.com",
    gatewayUrl,
    encryptionKey,
    fetcher: fake.fetcher,
  });
  fake.state.linked = true;
  const state = await refreshWhatsAppPairing(client(), {
    workspaceId: setup.workspace.id,
    gatewayUrl,
    encryptionKey,
    manifest,
    component,
    fetcher: fake.fetcher,
  });
  if (state.status !== "connected") throw new Error("WhatsApp did not connect.");
  return { ...setup, fake, installationId: state.installationId };
}

const question = (patch: Record<string, unknown> = {}, id = "MSG1"): PluginEvent => ({
  id,
  occurredAt: "2026-12-24T10:00:00.000Z",
  kind: "team_chat.message",
  data: {
    channelId: GROUP,
    senderId: "111@lid",
    senderAltId: "2348011111111@s.whatsapp.net",
    senderName: "Ada",
    text: "what did we decide about pricing?",
    messageId: id,
    replyThreadId: id,
    direct: false,
    ...patch,
  },
});

describe("connecting a WhatsApp group", () => {
  it("shows the owner a code to post and keeps the gateway secret sealed", async () => {
    const setup = await workspace();
    const fake = gateway();
    await expect(
      startWhatsAppPairing(client(), {
        workspaceId: setup.workspace.id,
        userId: setup.reader.id,
        instanceUrl: "https://acme.example.com",
        gatewayUrl,
        encryptionKey,
        fetcher: fake.fetcher,
      }),
    ).rejects.toMatchObject({ code: "owner_required" });

    const started = await startWhatsAppPairing(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.owner.id,
      instanceUrl: "https://acme.example.com",
      gatewayUrl,
      encryptionKey,
      fetcher: fake.fetcher,
    });
    expect(started).toEqual({
      status: "pending",
      code: "BRAINO-ABCDE-FGHJK",
      number: "2348000000000",
      expiresAt: "2099-01-01T00:30:00.000Z",
    });
    expect(fake.state.calls[0]).toMatchObject({
      url: "https://plugins.braino.dev/v1/providers/whatsapp/pairings",
      body: JSON.stringify({ instanceUrl: "https://acme.example.com" }),
    });
    expect(await getWhatsAppState(client(), { workspaceId: setup.workspace.id })).toEqual(started);
    const stored = await db.query("SELECT * FROM whatsapp_pairings");
    expect(JSON.stringify(stored.rows)).not.toContain("gateway-secret");

    // Nothing is installed while the code has not been posted.
    const still = await refreshWhatsAppPairing(client(), {
      workspaceId: setup.workspace.id,
      gatewayUrl,
      encryptionKey,
      manifest,
      component,
      fetcher: fake.fetcher,
    });
    expect(still.status).toBe("pending");
    expect(fake.state.calls[1]?.signed).toBe(true);
    expect((await db.query("SELECT id FROM plugin_installations")).rows).toEqual([]);
  });

  it("installs the plugin once the code is posted, without becoming the Slack team chat", async () => {
    const setup = await connected();
    expect(await getWhatsAppState(client(), { workspaceId: setup.workspace.id })).toEqual({
      status: "connected",
      installationId: setup.installationId,
      groupName: "Acme founders",
    });
    expect((await db.query("SELECT 1 FROM whatsapp_pairings")).rows).toEqual([]);
    const row = await db.query<{ configuration: unknown }>(
      "SELECT configuration FROM plugin_installations",
    );
    expect(row.rows[0]?.configuration).toEqual({
      gateway_url: gatewayUrl,
      installation_id: "installation_abc",
      group_name: "Acme founders",
    });
    const connection = { workspaceId: setup.workspace.id, encryptionKey, host };
    expect(await resolveWorkspaceTeamChatPlugin(client(), connection)).toBeNull();
    const plugin = await resolveWorkspaceWhatsAppPlugin(client(), connection);
    expect(plugin?.installation).toEqual({
      workspaceId: setup.workspace.id,
      installationId: setup.installationId,
      pluginId: WHATSAPP_PLUGIN_ID,
    });
  });

  it("forgets a code the gateway says has expired", async () => {
    const setup = await workspace();
    const fake = gateway();
    await startWhatsAppPairing(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.owner.id,
      instanceUrl: "https://acme.example.com",
      gatewayUrl,
      encryptionKey,
      fetcher: fake.fetcher,
    });
    const expired = vi.fn(async () => Response.json({ status: "expired" }));
    expect(
      await refreshWhatsAppPairing(client(), {
        workspaceId: setup.workspace.id,
        gatewayUrl,
        encryptionKey,
        manifest,
        component,
        fetcher: expired as unknown as typeof fetch,
      }),
    ).toEqual({ status: "disconnected" });
    expect((await db.query("SELECT 1 FROM whatsapp_pairings")).rows).toEqual([]);
  });

  it("says why when the gateway refuses this Braino's address or the number is offline", async () => {
    const setup = await workspace();
    const start = (status: number) =>
      startWhatsAppPairing(client(), {
        workspaceId: setup.workspace.id,
        userId: setup.owner.id,
        instanceUrl: "http://localhost:3000",
        gatewayUrl,
        encryptionKey,
        fetcher: (async () => new Response("{}", { status })) as unknown as typeof fetch,
      });
    await expect(start(400)).rejects.toMatchObject({ code: "address_not_public" });
    await expect(start(503)).rejects.toMatchObject({ code: "whatsapp_offline" });
    await expect(start(500)).rejects.toMatchObject({ code: "gateway_unavailable" });
  });

  it("tells the gateway before removing the plugin, and keeps it when the gateway is down", async () => {
    const setup = await connected();
    const down = vi.fn(async () => new Response("", { status: 502 }));
    await expect(
      disconnectWhatsApp(client(), {
        workspaceId: setup.workspace.id,
        userId: setup.owner.id,
        encryptionKey,
        fetcher: down as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "gateway_unavailable" });
    expect((await db.query("SELECT id FROM plugin_installations")).rows).toHaveLength(1);

    setup.fake.state.calls.length = 0;
    await disconnectWhatsApp(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.owner.id,
      encryptionKey,
      fetcher: setup.fake.fetcher,
    });
    expect(setup.fake.state.calls).toEqual([
      {
        url: "https://plugins.braino.dev/v1/installations/installation_abc/whatsapp",
        body: JSON.stringify({ action: "disconnect" }),
        signed: true,
      },
    ]);
    expect((await db.query("SELECT id FROM plugin_installations")).rows).toEqual([]);
    expect(await getWhatsAppState(client(), { workspaceId: setup.workspace.id })).toEqual({
      status: "disconnected",
    });
  });
});

describe("knowing who asks in WhatsApp", () => {
  const drain = async (identityUrl?: string) => {
    const answer = vi.fn(async () => "Pricing is $10 a seat.");
    const send = vi.fn(async () => ({ externalId: "SENT1" }));
    await expect(
      processNextTeamChatEvent(client(), { answer, send, ...(identityUrl ? { identityUrl } : {}) }),
    ).resolves.toBe("processed");
    const sent = send.mock.calls[0]?.[0] as { message: { text: string; threadId?: string } };
    return { answer, send, text: sent.message.text, message: sent.message };
  };
  const enqueue = (
    setup: { workspace: { id: string }; installationId: string },
    event: PluginEvent,
  ) =>
    enqueueTeamChatEvents(client(), {
      workspaceId: setup.workspace.id,
      installationId: setup.installationId,
      events: [event],
    });

  it("reads a personal code however it is typed", () => {
    expect(teamChatLinkCodeIn("link abcd-efgh")).toBe("ABCD-EFGH");
    expect(teamChatLinkCodeIn("please LINK ABCDEFGH now")).toBe("ABCD-EFGH");
    expect(teamChatLinkCodeIn("the link is broken")).toBeNull();
  });

  it("does not answer a sender nobody has tied to a member, and says how to fix that", async () => {
    const setup = await connected();
    await enqueue(setup, question());
    const { answer, text } = await drain("https://acme.example.com/whatsapp");
    expect(answer).not.toHaveBeenCalled();
    expect(text).toBe(
      "I don't know who you are in this Braino yet. Sign in at https://acme.example.com/whatsapp, get your personal code, then tag me here and write: link CODE",
    );
    expect((await db.query("SELECT kind FROM workspace_operations")).rows).toEqual([]);
  });

  it("ties the sending account to the member whose code it sends, then answers as them", async () => {
    const setup = await connected();
    const { code } = await createTeamChatLinkCode(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.reader.id,
      provider: WHATSAPP_PLUGIN_ID,
    });
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const stored = await db.query("SELECT * FROM team_chat_link_codes");
    expect(JSON.stringify(stored.rows)).not.toContain(code);

    await enqueue(setup, question({ text: `link ${code.toLowerCase()}` }, "LINK1"));
    const linked = await drain();
    expect(linked.answer).not.toHaveBeenCalled();
    expect(linked.text).toBe("Done, Ada Reader. I now know this is you, so ask me anything.");
    expect(
      await listTeamChatIdentities(client(), {
        workspaceId: setup.workspace.id,
        userId: setup.reader.id,
        provider: WHATSAPP_PLUGIN_ID,
      }),
    ).toEqual([
      { externalUserId: "111@lid", createdAt: expect.any(String) },
      { externalUserId: "2348011111111@s.whatsapp.net", createdAt: expect.any(String) },
    ]);

    // Known by either id WhatsApp may show for the same person.
    await enqueue(
      setup,
      question({ senderId: "2348011111111@s.whatsapp.net", senderAltId: undefined }, "Q1"),
    );
    const asked = await drain();
    expect(asked.answer).toHaveBeenCalledWith({
      workspaceId: setup.workspace.id,
      userId: setup.reader.id,
      question: "what did we decide about pricing?",
    });
    expect(asked.message).toEqual({
      target: { kind: "channel", id: GROUP },
      text: "Pricing is $10 a seat.",
      threadId: "Q1",
    });
    expect((await db.query("SELECT kind FROM workspace_operations")).rows).toEqual([
      { kind: "reply" },
    ]);

    // The code worked once: someone else sending it gets nothing.
    await enqueue(
      setup,
      question({ senderId: "999@lid", senderAltId: undefined, text: `link ${code}` }, "LINK2"),
    );
    expect((await drain()).text).toContain("not valid any more");
    await enqueue(setup, question({ senderId: "999@lid", senderAltId: undefined }, "Q2"));
    expect((await drain()).answer).not.toHaveBeenCalled();
  });

  it("refuses an expired code and forgets a member's accounts when asked", async () => {
    const setup = await connected();
    const { code } = await createTeamChatLinkCode(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.reader.id,
      provider: WHATSAPP_PLUGIN_ID,
      now: new Date(Date.now() - 16 * 60 * 1000),
    });
    await enqueue(setup, question({ text: `link ${code}` }, "LINK1"));
    expect((await drain()).text).toContain("not valid any more");

    const fresh = await createTeamChatLinkCode(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.reader.id,
      provider: WHATSAPP_PLUGIN_ID,
    });
    await enqueue(setup, question({ text: `link ${fresh.code}` }, "LINK2"));
    await drain();
    await removeTeamChatIdentities(client(), {
      workspaceId: setup.workspace.id,
      userId: setup.reader.id,
      provider: WHATSAPP_PLUGIN_ID,
    });
    await enqueue(setup, question({}, "Q1"));
    expect((await drain()).answer).not.toHaveBeenCalled();
  });
});
