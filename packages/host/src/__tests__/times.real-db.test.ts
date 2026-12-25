import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { initializeSingleWorkspace } from "../single-workspace.js";
import {
  TIMES_DELIVERY_ATTEMPTS,
  deliverDueTimesEdition,
  editionDay,
  latestTimesEditionDay,
  loadTimesEdition,
  publishDueTimesEdition,
  publishTimesEdition,
  rankTimesCandidates,
  rankTimesCandidatesWithChat,
  readTimesSubscriptionToken,
  renderTimesEmail,
  renderTimesTeamChat,
  setTimesSubscription,
  timesPeriodStart,
  timesSubscriptionToken,
} from "../times.js";

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;

async function initializedWorkspace() {
  return initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
}

describe("Braino Times", () => {
  it("names an edition by the workspace's local calendar day", () => {
    const at = new Date("2026-11-12T00:30:00.000Z");

    expect(editionDay(at, "UTC")).toBe("2026-11-12");
    expect(editionDay(at, "America/Los_Angeles")).toBe("2026-11-11");
    expect(editionDay(at, "Africa/Lagos")).toBe("2026-11-12");
  });

  it("covers the previous local day across daylight-saving changes", () => {
    expect(
      timesPeriodStart(new Date("2026-03-09T07:05:00.000Z"), "America/Los_Angeles").toISOString(),
    ).toBe("2026-03-08T08:05:00.000Z");
    expect(
      timesPeriodStart(new Date("2026-11-02T08:05:00.000Z"), "America/Los_Angeles").toISOString(),
    ).toBe("2026-11-01T07:05:00.000Z");
  });

  it("renders the hosted newspaper layout for email and team chat", () => {
    const edition = {
      day: "2026-11-12",
      title: "The Acme Times",
      publishedAt: "2026-11-12T08:05:00.000Z",
      stories: Array.from({ length: 5 }, (_, index) => ({
        id: `decision_${index}`,
        collectionId: "collection_product",
        collectionHandle: "product-decisions",
        nodeType: "decision",
        headline: `Story ${index + 1}`,
        takeaway: `What the team learned in story ${index + 1}.`,
        url: `https://braino.example/product-decisions/decision_${index}`,
        by: { username: "alex", name: "Alex", via: "Claude Code" },
      })),
    };
    const numbers = {
      queries: 20,
      writes: 6,
      imports: 39,
      searchedTokens: 12_400,
      agentPullRequests: 2,
      viaBraino: 2,
      decisions: 5,
      supersedingDecisions: 1,
      topQueryers: [{ username: "alex", name: "Alex", via: "Claude Code", count: 12 }],
      topContributors: [{ username: "alex", name: "Alex", via: "MCP", count: 6 }],
      topIntegrations: [{ name: "GitHub", count: 39 }],
    };

    const email = renderTimesEmail(edition, "https://braino.example", numbers);
    expect(email.subject).toBe("The Acme Times · Thursday, November 12, 2026");
    expect(email.html).toContain("max-width:600px");
    expect(email.html).toContain("Daily edition");
    expect(email.html).toContain("font-size:26px");
    expect(email.html).toContain("In brief");
    expect(email.html).toContain("Top queryers");
    expect(email.html).toContain("Read it on the web");

    const teamChat = renderTimesTeamChat(edition, "https://braino.example", numbers);
    expect(teamChat.blocks[0]).toEqual({ type: "header", text: "The Acme Times" });
    expect(teamChat.blocks).toContainEqual({ type: "divider" });
    expect(teamChat.blocks).toContainEqual(
      expect.objectContaining({ type: "section", text: expect.stringContaining("**In brief**") }),
    );
    // Links are CommonMark's plain [label](url), the form team-chat plugins
    // translate: a bracketed destination reached Slack as a broken address.
    expect(teamChat.blocks).toContainEqual(
      expect.objectContaining({
        type: "section",
        text: expect.stringContaining(
          "**[Story 1](https://braino.example/product-decisions/decision_0)**",
        ),
      }),
    );
    expect(JSON.stringify(teamChat.blocks)).not.toContain("](<");
    expect(teamChat.blocks).toContainEqual(
      expect.objectContaining({
        type: "context",
        text: expect.stringContaining("20 queries · 6 writes · 39 imports"),
      }),
    );
  });

  it("ranks important records deterministically without a model", () => {
    const ranked = rankTimesCandidates([
      {
        id: "reference_1",
        collectionId: "collection_1",
        collectionHandle: "notes",
        nodeType: "reference",
        prose: "A useful reference",
        createdAt: "2026-11-12T07:00:00.000Z",
        links: 0,
        served: 0,
        replaces: false,
        by: null,
      },
      {
        id: "rule_1",
        collectionId: "collection_1",
        collectionHandle: "notes",
        nodeType: "rule",
        prose: "Always verify the release",
        createdAt: "2026-11-12T06:00:00.000Z",
        links: 1,
        served: 1,
        replaces: false,
        by: null,
      },
    ]);

    expect(ranked.map((story) => story.id)).toEqual(["rule_1", "reference_1"]);
    expect(ranked[0]?.headline).toBe("Always verify the release");
  });

  it("uses the active chat plugin to rank and write the front page", async () => {
    const candidates = [
      {
        id: "decision_1",
        collectionId: "collection_1",
        collectionHandle: "product",
        nodeType: "decision",
        prose: "Ship the shared Times implementation from open Braino.",
        createdAt: "2026-11-12T07:00:00.000Z",
        links: 0,
        served: 0,
        replaces: false,
        by: { username: "alex", name: "Alex", via: "Claude Code" },
      },
      {
        id: "rule_1",
        collectionId: "collection_1",
        collectionHandle: "product",
        nodeType: "rule",
        prose: "Hosted and self-hosted Braino must use the same product surface.",
        createdAt: "2026-11-12T06:00:00.000Z",
        links: 2,
        served: 1,
        replaces: false,
        by: null,
      },
    ];
    const complete = vi.fn().mockResolvedValue({
      model: "claude-opus-5-5",
      content: JSON.stringify({
        items: [
          {
            id: "decision_1",
            headline: "One Times for Every Braino",
            takeaway: "Open Braino now owns the edition used by every deployment.",
          },
          {
            id: "rule_1",
            headline: "Parity Becomes Product Law",
            takeaway: "Hosted and self-hosted surfaces must stay identical.",
          },
        ],
      }),
    });

    const stories = await rankTimesCandidatesWithChat(
      candidates,
      { complete },
      "https://braino.example",
    );

    expect(complete).toHaveBeenCalledWith({
      messages: [
        { role: "system", content: expect.stringContaining("Rank the records") },
        { role: "user", content: expect.stringContaining("[decision_1 · decision · product]") },
      ],
      responseSchema: expect.objectContaining({ type: "object" }),
    });
    expect(stories.map((story) => story.id)).toEqual(["decision_1", "rule_1"]);
    expect(stories[0]).toMatchObject({
      headline: "One Times for Every Braino",
      takeaway: "Open Braino now owns the edition used by every deployment.",
      by: { username: "alex", name: "Alex", via: "Claude Code" },
      url: "https://braino.example/product/decision_1",
    });
  });

  it("refuses to publish a degraded front page when the selected chat plugin fails", async () => {
    const candidates = [
      {
        id: "rule_1",
        collectionId: "collection_1",
        collectionHandle: "product",
        nodeType: "rule",
        prose: "One implementation everywhere",
        createdAt: "2026-11-12T06:00:00.000Z",
        links: 0,
        served: 0,
        replaces: false,
        by: null,
      },
    ];

    await expect(
      rankTimesCandidatesWithChat(candidates, {
        complete: vi.fn().mockRejectedValue(new Error("provider unavailable")),
      }),
    ).rejects.toThrow("provider unavailable");
  });

  it("refuses an incomplete ranking instead of filling it with raw record prose", async () => {
    const candidates = [
      {
        id: "rule_1",
        collectionId: "collection_1",
        collectionHandle: "product",
        nodeType: "rule",
        prose: "One implementation everywhere",
        createdAt: "2026-11-12T06:00:00.000Z",
        links: 0,
        served: 0,
        replaces: false,
        by: null,
      },
    ];

    await expect(
      rankTimesCandidatesWithChat(candidates, {
        complete: vi.fn().mockResolvedValue({
          model: "test",
          content: JSON.stringify({ items: [] }),
        }),
      }),
    ).rejects.toThrow("The Times model returned an invalid ranking.");
  });

  it("removes a failed edition claim so the selected model can retry the same day", async () => {
    const initialized = await initializedWorkspace();
    const collection = await db.query<{ id: string }>(
      "SELECT id FROM collections WHERE workspace_id = $1 ORDER BY id LIMIT 1",
      [initialized.workspace.id],
    );
    await db.query(
      `INSERT INTO nodes
         (id, collection_id, node_type, lifecycle, prose, created_at, updated_at)
       VALUES ('decision_retry', $1, 'decision', 'active', 'Retry the real model.',
               '2026-11-12T07:00:00.000Z', '2026-11-12T07:00:00.000Z')`,
      [collection.rows[0]?.id],
    );
    const input = {
      workspaceId: initialized.workspace.id,
      at: new Date("2026-11-12T08:05:00.000Z"),
      baseUrl: "https://braino.example",
    };

    await expect(
      publishTimesEdition(client(), {
        ...input,
        chat: { complete: vi.fn().mockRejectedValue(new Error("provider unavailable")) },
      }),
    ).rejects.toThrow("provider unavailable");
    await expect(
      db.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM times_editions WHERE workspace_id = $1",
        [initialized.workspace.id],
      ),
    ).resolves.toMatchObject({ rows: [{ count: "0" }] });

    await expect(publishTimesEdition(client(), { ...input, chat: null })).resolves.toMatchObject({
      day: "2026-11-12",
    });
  });

  it("publishes once per local day and keeps member and public editions scoped", async () => {
    const initialized = await initializedWorkspace();
    const collection = await db.query<{ id: string; handle: string }>(
      `UPDATE collections SET visibility = 'public'
        WHERE id = (SELECT id FROM collections WHERE workspace_id = $1 ORDER BY id LIMIT 1)
        RETURNING id, handle`,
      [initialized.workspace.id],
    );
    const publicCollection = collection.rows[0];
    if (!publicCollection) throw new Error("Expected an initialized collection.");
    const privateCollection = await db.query<{ id: string; handle: string }>(
      `SELECT id, handle FROM collections
        WHERE workspace_id = $1 AND id <> $2 ORDER BY id LIMIT 1`,
      [initialized.workspace.id, publicCollection.id],
    );
    const privateRow = privateCollection.rows[0];
    if (!privateRow) throw new Error("Expected a private initialized collection.");

    await db.query(
      `INSERT INTO nodes
         (id, collection_id, node_type, lifecycle, prose, locator, created_at, updated_at)
       VALUES
         ('rule_public', $1, 'rule', 'active', 'Public operating rule', NULL,
          '2026-11-12T07:00:00.000Z', '2026-11-12T07:00:00.000Z'),
         ('decision_private', $2, 'decision', 'active', 'Private product decision', NULL,
          '2026-11-12T06:00:00.000Z', '2026-11-12T06:00:00.000Z')`,
      [publicCollection.id, privateRow.id],
    );
    await db.query(
      `INSERT INTO query_events (workspace_id, collection_id, source, metadata, at)
       VALUES ($1, $2, 'ui', '{}', '2026-11-12T07:30:00.000Z')`,
      [initialized.workspace.id, publicCollection.id],
    );
    await db.query(
      `INSERT INTO changesets (collection_id, actor, source, metadata, recorded_at)
       VALUES ($1, $2, 'ui', '{"surface":"website"}', '2026-11-12T07:20:00.000Z')`,
      [publicCollection.id, initialized.owner.id],
    );
    await db.query(
      `INSERT INTO nodes
         (id, collection_id, node_type, lifecycle, prose, locator, created_at, updated_at)
       VALUES
         ('reference_imported', $1, 'reference', 'active', 'Imported pull request',
          'https://github.com/braino/braino/pull/42',
          '2026-11-12T07:10:00.000Z', '2026-11-12T07:10:00.000Z')`,
      [publicCollection.id],
    );
    const at = new Date("2026-11-12T08:05:00.000Z");

    const published = await publishTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      at,
      baseUrl: "https://braino.example",
      chat: null,
    });
    expect(published).toMatchObject({ day: "2026-11-12", title: "The Acme Times" });
    await expect(
      publishTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        at: new Date("2026-11-12T12:00:00.000Z"),
        baseUrl: "https://braino.example",
        chat: null,
      }),
    ).resolves.toBeNull();
    await expect(latestTimesEditionDay(client(), initialized.workspace.id)).resolves.toBe(
      "2026-11-12",
    );

    await expect(
      loadTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        day: "2026-11-12",
        userId: null,
      }),
    ).resolves.toEqual({ kind: "hidden" });

    await db.query("UPDATE workspaces SET times_public = true WHERE id = $1", [
      initialized.workspace.id,
    ]);
    const publicEdition = await loadTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      day: "2026-11-12",
      userId: null,
    });
    expect(publicEdition).toMatchObject({
      kind: "edition",
      public: true,
      day: "2026-11-12",
    });
    if (publicEdition.kind !== "edition") throw new Error("Expected a public edition.");
    expect(publicEdition.stories.map((story) => story.id)).toEqual(["rule_public"]);

    const memberEdition = await loadTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      day: "2026-11-12",
      userId: initialized.owner.id,
    });
    expect(memberEdition).toMatchObject({ kind: "edition", public: true });
    if (memberEdition.kind !== "edition") throw new Error("Expected a member edition.");
    expect(memberEdition.stories.map((story) => story.id)).toEqual([
      "rule_public",
      "decision_private",
    ]);
    expect(memberEdition.numbers).toMatchObject({ queries: 1, writes: 1, imports: 1 });
  });

  it("waits until the first local midnight for a workspace created today", async () => {
    const initialized = await initializedWorkspace();
    await db.query(
      `UPDATE workspaces
          SET times_timezone = 'America/Los_Angeles',
              created_at = '2026-11-12T18:00:00.000Z'
        WHERE id = $1`,
      [initialized.workspace.id],
    );

    await expect(
      publishDueTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        at: new Date("2026-11-12T20:00:00.000Z"),
        baseUrl: "https://braino.example",
        chat: null,
      }),
    ).resolves.toBeNull();
    await expect(
      publishDueTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        at: new Date("2026-11-13T08:05:00.000Z"),
        baseUrl: "https://braino.example",
        chat: null,
      }),
    ).resolves.toMatchObject({ day: "2026-11-13" });
  });

  it("delivers each published edition once through installed email and team chat", async () => {
    const initialized = await initializedWorkspace();
    await db.query(
      `UPDATE workspaces
          SET times_timezone = 'UTC', created_at = '2026-11-10T00:00:00.000Z'
        WHERE id = $1`,
      [initialized.workspace.id],
    );
    const at = new Date("2026-11-12T00:05:00.000Z");
    await publishTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      at,
      baseUrl: "https://braino.example",
      chat: null,
    });
    const emailSend = vi.fn().mockResolvedValue({ externalId: "email_1" });
    const teamChatSend = vi.fn().mockResolvedValue({ externalId: "message_1" });
    const teamChatConnect = vi.fn().mockResolvedValue({
      externalWorkspaceId: "T1",
      workspaceName: "Acme",
      botUserId: "U_BOT",
      channels: [{ id: "C_BRAINO", name: "braino" }],
    });
    const input = {
      workspaceId: initialized.workspace.id,
      at,
      baseUrl: "https://braino.example",
      chat: null,
      encryptionKey: "times-test-key-with-more-than-thirty-two-characters",
      email: { send: emailSend },
      teamChat: { connect: teamChatConnect, send: teamChatSend },
    };

    await expect(deliverDueTimesEdition(client(), input)).resolves.toEqual({
      delivered: 2,
      failed: 0,
    });
    await expect(deliverDueTimesEdition(client(), input)).resolves.toEqual({
      delivered: 0,
      failed: 0,
    });

    expect(emailSend).toHaveBeenCalledTimes(1);
    expect(emailSend).toHaveBeenCalledWith({
      to: ["owner@example.com"],
      subject: "The Acme Times · Thursday, November 12, 2026",
      text: expect.stringContaining("https://braino.example/times/2026-11-12"),
      html: expect.stringMatching(
        /supported-color-schemes.*prefers-color-scheme:dark.*class="groove".*masthead\.png\?t=.*class="key".*Switch to weekly.*Unsubscribe/s,
      ),
      headers: {
        "List-Unsubscribe": expect.stringMatching(
          /^<https:\/\/braino\.example\/digest\/unsubscribe\?t=.+>$/,
        ),
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    // The member's own link names their membership, and only theirs.
    const sent = emailSend.mock.calls[0]?.[0] as { headers: Record<string, string> };
    const token = new URL(sent.headers["List-Unsubscribe"].slice(1, -1)).searchParams.get("t");
    expect(readTimesSubscriptionToken(token ?? "", input.encryptionKey)).toEqual({
      workspaceId: initialized.workspace.id,
      userId: initialized.owner.id,
    });
    expect(
      readTimesSubscriptionToken(token ?? "", "another-key-with-more-than-thirty-two-chars"),
    ).toBeNull();
    // The paper goes to #braino, Señor Braino's channel, as on hosted Braino.
    expect(teamChatConnect).toHaveBeenCalledWith({ introductionChannel: "braino" });
    expect(teamChatSend).toHaveBeenCalledTimes(1);
    expect(teamChatSend).toHaveBeenCalledWith({
      target: { kind: "channel", id: "C_BRAINO" },
      text: expect.stringContaining("The Acme Times"),
      blocks: expect.arrayContaining([
        { type: "header", text: "The Acme Times" },
        expect.objectContaining({ type: "context", format: "markdown" }),
        { type: "divider" },
      ]),
    });
    const deliveries = await db.query<{
      transport: string;
      recipient: string;
      external_id: string;
    }>(
      `SELECT transport, recipient, external_id
         FROM times_deliveries
        ORDER BY transport, recipient`,
    );
    expect(deliveries.rows).toEqual([
      { transport: "email", recipient: initialized.owner.id, external_id: "email_1" },
      { transport: "team_chat", recipient: "braino", external_id: "message_1" },
    ]);
  });

  it("switches a member between daily, weekly and off from their link", async () => {
    const initialized = await initializedWorkspace();
    const key = "times-test-key-with-more-than-thirty-two-characters";
    const member = { workspaceId: initialized.workspace.id, userId: initialized.owner.id };
    const read = readTimesSubscriptionToken(timesSubscriptionToken(member, key), key);
    expect(read).toEqual(member);
    // A masthead token can't stand in for a subscription token.
    expect(readTimesSubscriptionToken("not-a-token", key)).toBeNull();

    await expect(setTimesSubscription(client(), { ...member, setting: "weekly" })).resolves.toEqual(
      { workspaceHandle: "acme", title: "The Acme Times" },
    );
    const digest = async () =>
      (
        await db.query<{ digest: string }>(
          "SELECT digest FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
          [member.workspaceId, member.userId],
        )
      ).rows[0]?.digest;
    expect(await digest()).toBe("weekly");
    await setTimesSubscription(client(), { ...member, setting: "off" });
    expect(await digest()).toBe("off");
    await expect(
      setTimesSubscription(client(), { ...member, userId: "user_gone", setting: "daily" }),
    ).resolves.toBeNull();
  });

  it("retries a failed destination without resending successful ones", async () => {
    const initialized = await initializedWorkspace();
    await db.query(
      `UPDATE workspaces
          SET times_timezone = 'UTC', created_at = '2026-11-10T00:00:00.000Z'
        WHERE id = $1`,
      [initialized.workspace.id],
    );
    const at = new Date("2026-11-12T00:05:00.000Z");
    await publishTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      at,
      baseUrl: "https://braino.example",
      chat: null,
    });
    const emailSend = vi
      .fn()
      .mockRejectedValueOnce(new Error("provider unavailable"))
      .mockResolvedValueOnce({ externalId: "email_retry" });
    const delivery = (attemptedAt: Date) =>
      deliverDueTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        at: attemptedAt,
        baseUrl: "https://braino.example",
        email: { send: emailSend },
        teamChat: null,
      });

    await expect(delivery(at)).resolves.toEqual({
      delivered: 0,
      failed: 1,
      reasons: ["email delivery_failed"],
    });
    await expect(delivery(new Date(at.getTime() + 4 * 60_000))).resolves.toEqual({
      delivered: 0,
      failed: 0,
    });
    await expect(delivery(new Date(at.getTime() + 5 * 60_000))).resolves.toEqual({
      delivered: 1,
      failed: 0,
    });
    expect(emailSend).toHaveBeenCalledTimes(2);
  });

  it("records why a destination failed and gives up after five tries", async () => {
    const initialized = await initializedWorkspace();
    await db.query(
      `UPDATE workspaces
          SET times_timezone = 'UTC', created_at = '2026-11-10T00:00:00.000Z'
        WHERE id = $1`,
      [initialized.workspace.id],
    );
    const at = new Date("2026-11-12T00:05:00.000Z");
    await publishTimesEdition(client(), {
      workspaceId: initialized.workspace.id,
      at,
      baseUrl: "https://braino.example",
      chat: null,
    });
    // A plugin failure carries a code and a status; its message may name an address.
    const refused = Object.assign(new Error("Refused owner@example.com"), {
      code: "execution_failed",
      status: 400,
    });
    const emailSend = vi.fn().mockRejectedValue(refused);
    const delivery = (tick: number) =>
      deliverDueTimesEdition(client(), {
        workspaceId: initialized.workspace.id,
        at: new Date(at.getTime() + tick * 5 * 60_000),
        baseUrl: "https://braino.example",
        email: { send: emailSend },
        teamChat: null,
      });

    for (let tick = 0; tick < TIMES_DELIVERY_ATTEMPTS; tick += 1) {
      await expect(delivery(tick)).resolves.toEqual({
        delivered: 0,
        failed: 1,
        reasons: ["email execution_failed:400"],
      });
    }
    await expect(delivery(TIMES_DELIVERY_ATTEMPTS)).resolves.toEqual({ delivered: 0, failed: 0 });
    expect(emailSend).toHaveBeenCalledTimes(TIMES_DELIVERY_ATTEMPTS);
    const stored = await db.query<{ attempts: number; last_error: string }>(
      "SELECT attempts, last_error FROM times_deliveries",
    );
    expect(stored.rows).toEqual([
      { attempts: TIMES_DELIVERY_ATTEMPTS, last_error: "execution_failed:400" },
    ]);
  });
});
