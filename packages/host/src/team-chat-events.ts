import { createHash, randomInt } from "node:crypto";
import { type PoolClient, recordWorkspaceReply } from "@braino/db";
import type { PluginEvent, TeamChatMessage, TeamChatSendResponse } from "@braino/plugin-runtime";
import { generateUlid } from "@braino/shared";

interface DeliveryRow {
  id: string;
  workspace_id: string;
  installation_id: string;
  actor_user_id: string | null;
  kind: string;
  data: unknown;
}

export interface TeamChatEventDependencies {
  /** Where a member gets their personal code, told to a sender nobody knows yet. */
  identityUrl?: string;
  answer(input: { workspaceId: string; userId: string; question: string }): Promise<string>;
  send(input: {
    workspaceId: string;
    installationId: string;
    message: TeamChatMessage;
  }): Promise<TeamChatSendResponse>;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is invalid.`);
  return value.trim();
}

const LINK_CODE_TTL_MS = 15 * 60 * 1000;
// No 0, 1, I, L or O: the code is read off one screen and typed on another.
const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LINK_COMMAND = /\blink\s+([A-Z2-9]{4})[-\s]?([A-Z2-9]{4})\b/i;

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The personal code in "link ABCD-EFGH", in its canonical form, or null. */
export function teamChatLinkCodeIn(text: string): string | null {
  const found = LINK_COMMAND.exec(text);
  return found?.[1] && found[2] ? `${found[1]}-${found[2]}`.toUpperCase() : null;
}

/**
 * A member's personal code for a chat that gives Braino no email to know them
 * by. Sending it from their own chat account proves both ends are theirs:
 * the Braino account that made the code and the chat account that sent it.
 * A new code replaces the member's earlier ones; only its digest is stored.
 */
export async function createTeamChatLinkCode(
  client: PoolClient,
  input: { workspaceId: string; userId: string; provider: string; now?: Date },
): Promise<{ code: string; expiresAt: string }> {
  const now = input.now ?? new Date();
  let letters = "";
  for (let index = 0; index < 8; index += 1) {
    letters += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  }
  const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS).toISOString();
  await client.query(
    `DELETE FROM team_chat_link_codes
      WHERE (workspace_id = $1 AND provider = $2 AND user_id = $3) OR expires_at < $4`,
    [input.workspaceId, input.provider, input.userId, now.toISOString()],
  );
  await client.query(
    `INSERT INTO team_chat_link_codes (code_digest, workspace_id, provider, user_id, expires_at)
     SELECT $1, $2, $3, u.id, $5
       FROM users u
       JOIN workspace_users wu ON wu.user_id = u.id AND wu.workspace_id = $2
      WHERE u.id = $4 AND u.deactivated_at IS NULL`,
    [digest(code), input.workspaceId, input.provider, input.userId, expiresAt],
  );
  return { code, expiresAt };
}

/** The chat accounts a member has tied to themselves, oldest first. */
export async function listTeamChatIdentities(
  client: PoolClient,
  input: { workspaceId: string; userId: string; provider: string },
): Promise<{ externalUserId: string; createdAt: string }[]> {
  const found = await client.query<{ external_user_id: string; created_at: Date | string }>(
    `SELECT external_user_id, created_at FROM team_chat_identities
      WHERE workspace_id = $1 AND provider = $2 AND user_id = $3
      ORDER BY created_at, external_user_id`,
    [input.workspaceId, input.provider, input.userId],
  );
  return found.rows.map((row) => ({
    externalUserId: row.external_user_id,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function removeTeamChatIdentities(
  client: PoolClient,
  input: { workspaceId: string; userId: string; provider: string },
): Promise<void> {
  await client.query(
    "DELETE FROM team_chat_identities WHERE workspace_id = $1 AND provider = $2 AND user_id = $3",
    [input.workspaceId, input.provider, input.userId],
  );
}

function senderIds(data: Record<string, unknown>): string[] {
  return [data.senderId, data.senderAltId].filter(
    (id): id is string => typeof id === "string" && id.trim().length > 0,
  );
}

/**
 * Uses the code in a "link" message: the chat account that sent it becomes
 * the member's. Returns the member's name, or null when the code is no good.
 */
async function claimLinkCode(
  client: PoolClient,
  delivery: DeliveryRow,
  data: Record<string, unknown>,
  code: string,
): Promise<{ userId: string; name: string } | null> {
  const ids = senderIds(data);
  if (ids.length === 0) return null;
  const claimed = await client.query<{ user_id: string; provider: string; name: string | null }>(
    `DELETE FROM team_chat_link_codes c
      USING plugin_installations i, users u, workspace_users wu
      WHERE c.code_digest = $1
        AND c.workspace_id = $2
        AND c.expires_at > now()
        AND i.id = $3 AND i.workspace_id = c.workspace_id
        AND i.manifest->>'id' = c.provider
        AND u.id = c.user_id AND u.deactivated_at IS NULL
        AND wu.user_id = u.id AND wu.workspace_id = c.workspace_id
      RETURNING c.user_id, c.provider, u.name`,
    [digest(code), delivery.workspace_id, delivery.installation_id],
  );
  const row = claimed.rows[0];
  if (!row) return null;
  for (const id of ids) {
    await client.query(
      `INSERT INTO team_chat_identities (workspace_id, provider, external_user_id, user_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, provider, external_user_id) DO UPDATE
         SET user_id = EXCLUDED.user_id, created_at = now()`,
      [delivery.workspace_id, row.provider, id, row.user_id],
    );
  }
  return { userId: row.user_id, name: row.name?.trim() || "" };
}

/** Persist canonical team-chat events before acknowledging the provider. */
export async function enqueueTeamChatEvents(
  client: PoolClient,
  input: {
    workspaceId: string;
    installationId: string;
    events: readonly PluginEvent[];
  },
): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;
  for (const event of input.events) {
    if (event.kind !== "team_chat.message" && event.kind !== "team_chat.uninstalled") continue;
    let data = { ...event.data };
    let actorUserId: string | null = null;
    if (event.kind === "team_chat.message" && typeof data.senderEmail === "string") {
      const senderEmail = requiredText(data.senderEmail, "Team chat sender email").toLowerCase();
      const { senderEmail: _senderEmail, ...storedData } = data;
      data = storedData;
      const actor = await client.query<{ id: string }>(
        `SELECT u.id
           FROM users u
           JOIN workspace_users wu ON wu.user_id = u.id AND wu.workspace_id = $1
          WHERE lower(u.email) = $2 AND u.deactivated_at IS NULL
          LIMIT 1`,
        [input.workspaceId, senderEmail],
      );
      actorUserId = actor.rows[0]?.id ?? null;
    } else if (event.kind === "team_chat.message") {
      // No email (WhatsApp): the sender is whoever tied this chat account to
      // themselves with a personal code. The account id stays with the event
      // so a "link" message can do exactly that.
      requiredText(data.senderId, "Team chat sender");
      data = { ...data, identifiedBy: "id" };
      const actor = await client.query<{ id: string }>(
        `SELECT u.id
           FROM team_chat_identities t
           JOIN plugin_installations i
             ON i.id = $2 AND i.workspace_id = t.workspace_id AND i.manifest->>'id' = t.provider
           JOIN users u ON u.id = t.user_id AND u.deactivated_at IS NULL
           JOIN workspace_users wu ON wu.user_id = u.id AND wu.workspace_id = t.workspace_id
          WHERE t.workspace_id = $1 AND t.external_user_id = ANY($3::text[])
          ORDER BY t.created_at DESC
          LIMIT 1`,
        [input.workspaceId, input.installationId, senderIds(data)],
      );
      actorUserId = actor.rows[0]?.id ?? null;
    }
    const inserted = await client.query(
      `INSERT INTO plugin_event_deliveries
         (id, workspace_id, installation_id, actor_user_id, external_id, kind, occurred_at, data)
       SELECT $1, $2, $3, $4, $5, $6, $7::timestamptz, $8::jsonb
        WHERE EXISTS (
          SELECT 1 FROM plugin_installations
           WHERE id = $3 AND workspace_id = $2 AND enabled
        )
       ON CONFLICT (installation_id, external_id) DO NOTHING
       RETURNING id`,
      [
        `plugin_event_${generateUlid()}`,
        input.workspaceId,
        input.installationId,
        actorUserId,
        event.id,
        event.kind,
        event.occurredAt,
        JSON.stringify(data),
      ],
    );
    if (inserted.rows.length > 0) created += 1;
    else skipped += 1;
  }
  return { created, skipped };
}

async function claim(client: PoolClient): Promise<DeliveryRow | null> {
  const found = await client.query<DeliveryRow>(
    `WITH candidate AS (
       SELECT id
         FROM plugin_event_deliveries
        WHERE processed_at IS NULL
          AND available_at <= now()
          AND (locked_at IS NULL OR locked_at < now() - interval '5 minutes')
        ORDER BY available_at, created_at, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     UPDATE plugin_event_deliveries d
        SET locked_at = now(), attempts = attempts + 1, last_error = NULL
       FROM candidate, plugin_installations i
      WHERE d.id = candidate.id
        AND i.id = d.installation_id
        AND i.workspace_id = d.workspace_id
        AND i.enabled
      RETURNING d.id, d.workspace_id, d.installation_id, d.actor_user_id,
                d.kind, d.data`,
  );
  return found.rows[0] ?? null;
}

/** Drain one delivery. A scheduler loop supplies the model and outbound plugin. */
export async function processNextTeamChatEvent(
  client: PoolClient,
  dependencies: TeamChatEventDependencies,
): Promise<"empty" | "processed" | "failed"> {
  const delivery = await claim(client);
  if (!delivery) return "empty";
  try {
    if (delivery.kind === "team_chat.uninstalled") {
      await client.query(
        `UPDATE plugin_installations
            SET enabled = false, updated_at = now()
          WHERE id = $1 AND workspace_id = $2`,
        [delivery.installation_id, delivery.workspace_id],
      );
    } else {
      const data = object(delivery.data);
      const text = requiredText(data.text, "Team chat message text");
      const byId = data.identifiedBy === "id";
      const code = byId ? teamChatLinkCodeIn(text) : null;
      let answered = false;
      let answer: string;
      if (code) {
        const linked = await claimLinkCode(client, delivery, data, code);
        answer = linked
          ? `Done${linked.name ? `, ${linked.name}` : ""}. I now know this is you, so ask me anything.`
          : "That code is not valid any more. Codes last 15 minutes and work once: get a new one and send it again.";
      } else if (delivery.actor_user_id) {
        answer = await dependencies.answer({
          workspaceId: delivery.workspace_id,
          userId: delivery.actor_user_id,
          question: text,
        });
        answered = true;
      } else if (byId) {
        answer = `I don't know who you are in this Braino yet. ${
          dependencies.identityUrl ? `Sign in at ${dependencies.identityUrl}` : "Sign in to Braino"
        }, get your personal code, then tag me here and write: link CODE`;
      } else {
        answer = "Your Slack email is not a member of this Braino workspace.";
      }
      const threadId =
        typeof data.replyThreadId === "string" && data.replyThreadId.trim()
          ? data.replyThreadId.trim()
          : undefined;
      await dependencies.send({
        workspaceId: delivery.workspace_id,
        installationId: delivery.installation_id,
        message: {
          target: { kind: "channel", id: requiredText(data.channelId, "Team chat channel") },
          text: answer,
          ...(threadId ? { threadId } : {}),
        },
      });
      if (answered && delivery.actor_user_id) {
        await recordWorkspaceReply(
          client,
          delivery.workspace_id,
          delivery.id,
          delivery.actor_user_id,
        );
      }
    }
    await client.query(
      `UPDATE plugin_event_deliveries
          SET processed_at = now(), locked_at = NULL, last_error = NULL
        WHERE id = $1`,
      [delivery.id],
    );
    return "processed";
  } catch {
    await client.query(
      `UPDATE plugin_event_deliveries
          SET locked_at = NULL,
              last_error = 'delivery_failed',
              available_at = now() + LEAST(attempts, 60) * interval '1 second'
        WHERE id = $1`,
      [delivery.id],
    );
    return "failed";
  }
}
