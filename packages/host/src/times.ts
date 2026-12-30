import { type PoolClient, readWorkspaceUsage } from "@braino/db";
import type {
  ChatCompleteCapability,
  EmailMessage,
  EmailSendResponse,
  TeamChatBlock,
  TeamChatConnectRequest,
  TeamChatConnectResponse,
  TeamChatMessage,
  TeamChatSendResponse,
} from "@braino/plugin-runtime";
import { openIntegrationSecret, sealIntegrationSecret } from "@braino/shared/integration-secret";

export const DEFAULT_TIMES_TIME_ZONE = "America/Los_Angeles";
export const TIMES_STORY_LIMIT = 15;
export const TIMES_FRONT_PAGE_STORIES = 8;

export interface TimesCandidate {
  id: string;
  collectionId: string;
  collectionHandle: string;
  nodeType: string;
  prose: string;
  createdAt: string;
  links: number;
  served: number;
  replaces: boolean;
  by: TimesByline | null;
}

export interface TimesByline {
  username: string;
  name: string | null;
  via: string | null;
}

export interface TimesStory {
  id: string;
  collectionId: string;
  collectionHandle: string;
  nodeType: string;
  headline: string;
  takeaway: string;
  url: string;
  by: TimesByline | null;
}

export interface TimesEdition {
  day: string;
  title: string;
  publishedAt: string;
  stories: TimesStory[];
}

export interface TimesEditionNumbers {
  queries: number;
  writes: number;
  imports: number;
  searchedTokens: number;
  agentPullRequests: number;
  viaBraino: number;
  decisions: number;
  supersedingDecisions: number;
  topQueryers: TimesActorCount[];
  topContributors: TimesActorCount[];
  topIntegrations: TimesIntegrationCount[];
}

export interface TimesActorCount {
  username: string;
  name: string | null;
  via: string | null;
  count: number;
}

export interface TimesIntegrationCount {
  name: string;
  count: number;
}

export type TimesEditionRead =
  | { kind: "hidden" }
  | { kind: "missing" }
  | ({ kind: "edition"; public: boolean; numbers: TimesEditionNumbers } & TimesEdition);

export interface TimesEmailTransport {
  send(input: EmailMessage): Promise<EmailSendResponse>;
}

export interface TimesTeamChatTransport {
  connect(input: TeamChatConnectRequest): Promise<TeamChatConnectResponse>;
  send(input: TeamChatMessage): Promise<TeamChatSendResponse>;
}

/** The team-chat channel the paper goes to, Señor Braino's own, as on hosted
 *  Braino (Alexander, 2026-11-05: "Make sure that the name of that channel by
 *  default is #braino"). The plugin finds or creates it and joins it. */
export const TIMES_TEAM_CHAT_CHANNEL = "braino";

const TYPE_POINTS: Record<string, number> = { rule: 3, decision: 2 };
const TIMES_PROSE_CHARS = 1_200;

const TIMES_RANKING_SYSTEM = `You pick what a team most needs to know from the records added to its shared memory, Braino: the rules it follows, the decisions it made, its ideas, references and the rest.

Rank the records you are given from most to least important to the team as a whole. Lessons, rules and decisions that change how the team works come first; routine or minor records come last. They make the front page of the team's newspaper, so for each one write a headline, a newspaper's, under 10 words, and a takeaway: one plain sentence, under 25 words, that says what was learned or decided. Draw both from that record alone and write them in its language, in the third person, never the first. Use the record's id exactly as given. Rank every record.`;

const TIMES_RANKING_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          headline: { type: "string" },
          takeaway: { type: "string" },
        },
        required: ["id", "headline", "takeaway"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

interface TimesPick {
  id: string;
  headline: string;
  takeaway: string;
}

export interface TimesQueryClient {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

function datePart(at: Date, timeZone: string, type: "year" | "month" | "day"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  return parts.find((part) => part.type === type)?.value ?? "";
}

export function editionDay(at: Date, timeZone: string): string {
  return [
    datePart(at, timeZone, "year"),
    datePart(at, timeZone, "month"),
    datePart(at, timeZone, "day"),
  ].join("-");
}

function localHour(at: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en", {
    timeZone,
    hour: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(at)
    .find((part) => part.type === "hour")?.value;
  return Number(hour ?? 0);
}

export function timesPeriodStart(at: Date, timeZone: string): Date {
  const before = new Date(at.getTime() - 24 * 60 * 60 * 1_000);
  const hour = localHour(before, timeZone);
  return new Date(before.getTime() + (hour >= 12 ? 24 - hour : -hour) * 60 * 60 * 1_000);
}

function headline(prose: string): string {
  const first = prose
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
    ?.replace(/^#+\s*/, "");
  if (!first) return "Untitled record";
  return first.length > 120 ? `${first.slice(0, 119)}…` : first;
}

function score(candidate: TimesCandidate): number {
  return (
    (TYPE_POINTS[candidate.nodeType] ?? 1) +
    (candidate.replaces ? 2 : 0) +
    Math.log2(1 + candidate.served) +
    Math.log2(1 + candidate.links)
  );
}

export function shortlistTimesCandidates(candidates: TimesCandidate[]): TimesCandidate[] {
  return candidates
    .map((candidate) => ({ candidate, score: score(candidate) }))
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.candidate.createdAt.localeCompare(left.candidate.createdAt) ||
        left.candidate.id.localeCompare(right.candidate.id),
    )
    .slice(0, TIMES_STORY_LIMIT)
    .map(({ candidate }) => candidate);
}

export function timesRankingPrompt(
  candidates: TimesCandidate[],
  periodLabel = "yesterday",
): string {
  const records = candidates.map((candidate) => {
    const prose = candidate.prose.trim();
    const text =
      prose.length > TIMES_PROSE_CHARS ? `${prose.slice(0, TIMES_PROSE_CHARS - 1)}…` : prose;
    return `[${candidate.id} · ${candidate.nodeType} · ${candidate.collectionHandle}]\n${text}`;
  });
  return `These records were added ${periodLabel}.\n\n${records.join("\n\n")}`;
}

export type TimesStoryUrl = (candidate: TimesCandidate, baseUrl: string) => string;

function defaultStoryUrl(candidate: TimesCandidate, baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/${candidate.collectionHandle}/${candidate.id}`;
}

function mergeTimesRanking(
  candidates: TimesCandidate[],
  picks: TimesPick[] | null,
  baseUrl: string,
  storyUrl: TimesStoryUrl,
): TimesStory[] {
  const remaining = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const stories: TimesStory[] = [];
  const add = (candidate: TimesCandidate, pick?: TimesPick) => {
    remaining.delete(candidate.id);
    stories.push({
      id: candidate.id,
      collectionId: candidate.collectionId,
      collectionHandle: candidate.collectionHandle,
      nodeType: candidate.nodeType,
      headline: pick?.headline.trim() || headline(candidate.prose),
      takeaway: pick?.takeaway.trim() ?? "",
      url: storyUrl(candidate, baseUrl),
      by: candidate.by,
    });
  };
  for (const pick of picks ?? []) {
    const candidate = remaining.get(pick.id);
    if (candidate) add(candidate, pick);
  }
  for (const candidate of remaining.values()) add(candidate);
  return stories;
}

export function rankTimesCandidates(
  candidates: TimesCandidate[],
  baseUrl = "",
  storyUrl: TimesStoryUrl = defaultStoryUrl,
): TimesStory[] {
  return mergeTimesRanking(shortlistTimesCandidates(candidates), null, baseUrl, storyUrl);
}

function parseTimesPicks(content: string, candidates: TimesCandidate[]): TimesPick[] | null {
  try {
    const parsed = JSON.parse(content) as { items?: unknown };
    if (!Array.isArray(parsed.items)) return null;
    if (parsed.items.length !== candidates.length) return null;
    const candidateIds = new Set(candidates.map((candidate) => candidate.id));
    const pickedIds = new Set<string>();
    const picks: TimesPick[] = [];
    for (const item of parsed.items) {
      if (item === null || typeof item !== "object") return null;
      const pick = item as TimesPick;
      if (
        typeof pick.id !== "string" ||
        !candidateIds.has(pick.id) ||
        pickedIds.has(pick.id) ||
        typeof pick.headline !== "string" ||
        pick.headline.trim().length === 0 ||
        typeof pick.takeaway !== "string" ||
        pick.takeaway.trim().length === 0
      )
        return null;
      pickedIds.add(pick.id);
      picks.push(pick);
    }
    return picks;
  } catch {
    return null;
  }
}

export async function rankTimesCandidatesWithChat(
  candidates: TimesCandidate[],
  chat: ChatCompleteCapability | null,
  baseUrl = "",
  storyUrl: TimesStoryUrl = defaultStoryUrl,
  periodLabel = "yesterday",
): Promise<TimesStory[]> {
  const shortlist = shortlistTimesCandidates(candidates);
  if (shortlist.length === 0) return [];
  if (!chat) return mergeTimesRanking(shortlist, null, baseUrl, storyUrl);
  const response = await chat.complete({
    messages: [
      { role: "system", content: TIMES_RANKING_SYSTEM },
      { role: "user", content: timesRankingPrompt(shortlist, periodLabel) },
    ],
    responseSchema: TIMES_RANKING_SCHEMA,
  });
  const picks = parseTimesPicks(response.content, shortlist);
  if (!picks) throw new Error("The Times model returned an invalid ranking.");
  return mergeTimesRanking(shortlist, picks, baseUrl, storyUrl);
}

function agentName(
  source: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  const surface = typeof metadata?.surface === "string" ? metadata.surface : null;
  const client = typeof metadata?.client === "string" ? metadata.client : null;
  const auth = typeof metadata?.auth === "string" ? metadata.auth : null;
  const tokenName =
    typeof metadata?.token_name === "string" && metadata.token_name.trim()
      ? metadata.token_name.trim()
      : typeof metadata?.client_name === "string" && metadata.client_name.trim()
        ? metadata.client_name.trim()
        : null;
  if (surface === "senor_braino" && client === "website") return "Señor Braino on website";
  if (surface === "website" || source === "ui") return null;
  if (surface === "slack" || source === "slack") return "Slack";
  if (surface === "mcp" || source === "mcp") return "MCP";
  if (source === "api" && tokenName) return tokenName;
  if (source === "api" && auth === "bearer") return "Braino hook";
  if (source === "api" && auth) return "Agent";
  if (source === "api" || source === "import") return "Import";
  if (source === "reset") return "Reset";
  if (source === "system") return "System";
  return source ? source.replaceAll("_", " ") : null;
}

export async function loadTimesCandidates(
  client: TimesQueryClient,
  input: { workspaceId: string; since: Date; until: Date },
): Promise<TimesCandidate[]> {
  const result = await client.query<{
    id: string;
    collection_id: string;
    collection_handle: string;
    node_type: string;
    prose: string;
    created_at: Date | string;
    links: number;
    served: number;
    replaces: boolean;
    username: string | null;
    name: string | null;
    source: string | null;
    metadata: Record<string, unknown> | null;
  }>(
    `WITH served AS (
       SELECT item->>'id' AS id, count(*)::int AS count
         FROM query_events q
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(q.metadata->'served') = 'array'
               THEN q.metadata->'served' ELSE '[]'::jsonb END
        ) item
        WHERE q.workspace_id = $1 AND q.at >= $2 AND q.at < $3
        GROUP BY item->>'id'
     )
     SELECT n.id, n.collection_id, c.handle AS collection_handle,
            n.node_type, n.prose, n.created_at,
            (SELECT count(*)::int FROM edges e
              WHERE (e.from_id = n.id OR e.to_id = n.id)
                AND e.edge_type <> 'attributed_to' AND e.lifecycle <> 'retired') AS links,
            coalesce(s.count, 0) AS served,
            EXISTS (
              SELECT 1 FROM edges e
               WHERE e.from_id = n.id AND e.edge_type = 'replaces'
                 AND e.lifecycle <> 'retired'
            ) AS replaces,
            u.username, u.name, made.source, made.metadata
       FROM nodes n
       JOIN collections c ON c.id = n.collection_id
       LEFT JOIN served s ON s.id = n.id
       LEFT JOIN users u ON u.id = n.created_by
       LEFT JOIN LATERAL (
         SELECT cs.source, cs.metadata
           FROM node_versions v
           JOIN changesets cs ON cs.tx_id = v.tx_id
          WHERE v.entity_id = n.id
          ORDER BY v.version
          LIMIT 1
       ) made ON true
      WHERE c.workspace_id = $1 AND c.deleted_at IS NULL
        AND n.lifecycle <> 'retired' AND n.node_type NOT IN ('log', 'principal')
        AND n.created_at >= $2 AND n.created_at < $3
        AND coalesce(n.locator, '') !~ '^https://github\\.com/[^/]+/[^/]+/(pull|issues)/[0-9]+$'
      ORDER BY n.created_at DESC, n.id`,
    [input.workspaceId, input.since.toISOString(), input.until.toISOString()],
  );
  return result.rows.map((row) => ({
    id: row.id,
    collectionId: row.collection_id,
    collectionHandle: row.collection_handle,
    nodeType: row.node_type,
    prose: row.prose,
    createdAt: new Date(row.created_at).toISOString(),
    links: row.links,
    served: row.served,
    replaces: row.replaces,
    by: row.username
      ? { username: row.username, name: row.name, via: agentName(row.source, row.metadata) }
      : null,
  }));
}

export async function publishTimesEdition(
  client: PoolClient,
  input: {
    workspaceId: string;
    at: Date;
    baseUrl: string;
    chat: ChatCompleteCapability | null;
  },
): Promise<TimesEdition | null> {
  const workspace = await client.query<{
    name: string;
    times_timezone: string;
  }>("SELECT name, times_timezone FROM workspaces WHERE id = $1", [input.workspaceId]);
  const row = workspace.rows[0];
  if (!row) return null;
  const day = editionDay(input.at, row.times_timezone);
  const claimed = await client.query(
    `INSERT INTO times_editions
       (workspace_id, cadence, edition_day, published_at, stories)
     VALUES ($1, 'daily', $2::date, $3, '[]'::jsonb)
     ON CONFLICT (workspace_id, cadence, edition_day) DO NOTHING
     RETURNING edition_day`,
    [input.workspaceId, day, input.at.toISOString()],
  );
  if (claimed.rows.length === 0) return null;
  try {
    const stories = await rankTimesCandidatesWithChat(
      await loadTimesCandidates(client, {
        workspaceId: input.workspaceId,
        since: timesPeriodStart(input.at, row.times_timezone),
        until: input.at,
      }),
      input.chat,
      input.baseUrl,
    );
    await client.query(
      `UPDATE times_editions SET stories = $4::jsonb
        WHERE workspace_id = $1 AND cadence = 'daily' AND edition_day = $2::date
          AND published_at = $3`,
      [input.workspaceId, day, input.at.toISOString(), JSON.stringify(stories)],
    );
    return {
      day,
      title: `The ${row.name} Times`,
      publishedAt: input.at.toISOString(),
      stories,
    };
  } catch (error) {
    await client.query(
      `DELETE FROM times_editions
        WHERE workspace_id = $1 AND cadence = 'daily' AND edition_day = $2::date
          AND published_at = $3`,
      [input.workspaceId, day, input.at.toISOString()],
    );
    throw error;
  }
}

export async function publishDueTimesEdition(
  client: PoolClient,
  input: {
    workspaceId: string;
    at: Date;
    baseUrl: string;
    chat: ChatCompleteCapability | null;
  },
): Promise<TimesEdition | null> {
  const workspace = await client.query<{
    created_at: Date | string;
    times_timezone: string;
  }>("SELECT created_at, times_timezone FROM workspaces WHERE id = $1", [input.workspaceId]);
  const row = workspace.rows[0];
  if (!row) return null;
  const today = editionDay(input.at, row.times_timezone);
  const createdDay = editionDay(new Date(row.created_at), row.times_timezone);
  if (createdDay === today && localHour(input.at, row.times_timezone) !== 0) return null;
  return publishTimesEdition(client, input);
}

function cadenceDue(cadence: string, at: Date, timeZone: string): boolean {
  if (cadence === "daily") return true;
  if (cadence !== "weekly") return false;
  return new Intl.DateTimeFormat("en", { timeZone, weekday: "short" }).format(at) === "Mon";
}

/** How often a member gets the Times by email (workspace_users.digest). */
export type TimesSubscriptionSetting = "daily" | "weekly" | "off";

/**
 * The token in a member's Times links (ported from hosted Braino's digest
 * links, decision_01M652ETR2916951514W1EKQCG): it names the membership, so
 * switching between daily and weekly, or unsubscribing, takes one click
 * without signing in, and a mail client's one-click unsubscribe works.
 */
export function timesSubscriptionToken(
  member: { workspaceId: string; userId: string },
  encryptionKey: string,
): string {
  return sealIntegrationSecret(
    JSON.stringify(["times-subscription", member.workspaceId, member.userId]),
    encryptionKey,
  );
}

/** The membership a Times link names, or null if it was cut short or tampered with. */
export function readTimesSubscriptionToken(
  token: string,
  encryptionKey: string,
): { workspaceId: string; userId: string } | null {
  try {
    const [kind, workspaceId, userId] = JSON.parse(
      openIntegrationSecret(token, encryptionKey),
    ) as unknown[];
    if (kind !== "times-subscription") return null;
    if (typeof workspaceId !== "string" || typeof userId !== "string") return null;
    return { workspaceId, userId };
  } catch {
    return null;
  }
}

/**
 * Sets how often a member gets the Times by email. Returns the workspace's
 * handle and its paper's title, or null when they are no longer a member.
 */
export async function setTimesSubscription(
  client: PoolClient,
  input: { workspaceId: string; userId: string; setting: TimesSubscriptionSetting },
): Promise<{ workspaceHandle: string; title: string } | null> {
  const { rows } = await client.query<{ handle: string; name: string }>(
    `UPDATE workspace_users wu SET digest = $3
       FROM workspaces w
      WHERE w.id = wu.workspace_id AND wu.workspace_id = $1 AND wu.user_id = $2
      RETURNING w.handle, w.name`,
    [input.workspaceId, input.userId, input.setting],
  );
  const row = rows[0];
  return row ? { workspaceHandle: row.handle, title: `The ${row.name} Times` } : null;
}

/** A member's links: the switch between daily and weekly, and unsubscribe. */
export interface TimesSubscriptionLinks {
  setting: "daily" | "weekly";
  switchUrl: string;
  unsubscribeUrl: string;
}

function timesSubscriptionLinks(
  baseUrl: string,
  setting: "daily" | "weekly",
  token: string,
): TimesSubscriptionLinks {
  const base = baseUrl.replace(/\/+$/, "");
  const query = new URLSearchParams({ t: token });
  return {
    setting,
    switchUrl: `${base}/digest/${setting === "daily" ? "weekly" : "daily"}?${query}`,
    unsubscribeUrl: `${base}/digest/unsubscribe?${query}`,
  };
}

function timesUrl(baseUrl: string, day: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/times/${day}`;
}

export function timesMastheadUrl(baseUrl: string, title: string, encryptionKey: string): string {
  const token = sealIntegrationSecret(JSON.stringify(["masthead", title]), encryptionKey);
  return `${baseUrl.replace(/\/+$/, "")}/masthead.png?${new URLSearchParams({ t: token })}`;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}K`;
  return count(value);
}

function editionDate(edition: TimesEdition, timeZone = "UTC"): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(edition.publishedAt));
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function actorName(actor: TimesActorCount | TimesByline): string {
  const person = actor.name?.trim() || `@${actor.username}`;
  return `${person}${actor.via ? ` via ${actor.via}` : ""}`;
}

function metricsLine(numbers: TimesEditionNumbers): string {
  const stats = [
    `${numbers.queries} ${numbers.queries === 1 ? "query" : "queries"}`,
    `${numbers.writes} ${numbers.writes === 1 ? "write" : "writes"}`,
    `${numbers.imports} ${numbers.imports === 1 ? "import" : "imports"}`,
    `${formatTokens(numbers.searchedTokens)} tokens searched`,
  ];
  if (numbers.agentPullRequests > 0) {
    stats.push(
      `${numbers.agentPullRequests} agent pull ${numbers.agentPullRequests === 1 ? "request" : "requests"}`,
      `${numbers.viaBraino} through Braino`,
    );
  }
  return `${stats.join(" · ")} the day before`;
}

function editorialLine(numbers: TimesEditionNumbers): string {
  const decisions =
    numbers.decisions === 0
      ? "no new decisions"
      : `${count(numbers.decisions)} ${numbers.decisions === 1 ? "decision" : "decisions"}${
          numbers.supersedingDecisions === 0
            ? ""
            : numbers.decisions === 1
              ? " (superseding an earlier one)"
              : ` (${count(numbers.supersedingDecisions)} superseding ${
                  numbers.supersedingDecisions === 1 ? "an earlier one" : "earlier ones"
                })`
        }`;
  const queries =
    numbers.queries === 0
      ? "no queries"
      : `${count(numbers.queries)} ${numbers.queries === 1 ? "query" : "queries"}${
          numbers.searchedTokens > 0
            ? `, searching ${formatTokens(numbers.searchedTokens)} tokens`
            : ""
        }`;
  return `Yesterday: ${decisions} and ${queries}.`;
}

/** A CommonMark link with a plain destination, the form team-chat plugins
 *  translate (Braino's addresses hold no spaces or parentheses). */
function markdownLink(label: string, url: string): string {
  return `[${label.replaceAll("[", "(").replaceAll("]", ")")}](${url})`;
}

/** Provider-neutral rich team-chat edition. The Slack plugin translates these
 * blocks to Block Kit; another team-chat plugin can map the same contract to
 * its own native cards. */
export function renderTimesTeamChat(
  edition: TimesEdition,
  baseUrl: string,
  numbers: TimesEditionNumbers,
  timeZone = "UTC",
): { text: string; blocks: TeamChatBlock[] } {
  const base = baseUrl.replace(/\/+$/, "");
  const front = edition.stories.slice(0, 3);
  const briefs = edition.stories.slice(3, 8);
  const story = (item: TimesStory, brief = false): TeamChatBlock => ({
    type: "section",
    format: "markdown",
    text: [
      `**${markdownLink(item.headline, item.url)}**`,
      ...(!brief && item.takeaway ? [item.takeaway] : []),
      ...(item.by ? [`_By ${actorName(item.by)}_`] : []),
      `_${capitalize(item.nodeType)} · ${markdownLink(item.collectionHandle, `${base}/${item.collectionHandle}`)}_`,
    ].join("\n"),
  });
  const people = (heading: string, rows: TimesActorCount[]): TeamChatBlock => ({
    type: "section",
    format: "markdown",
    text: [
      `**${heading}**`,
      ...(rows.length
        ? rows.slice(0, 10).map((row) => `• ${actorName(row)}: ${count(row.count)}`)
        : ["None yesterday."]),
    ].join("\n"),
  });
  const blocks: TeamChatBlock[] = [
    { type: "header", text: edition.title },
    {
      type: "context",
      format: "markdown",
      text: `Daily edition · ${editionDate(edition, timeZone)} · ${markdownLink("Open on the web", timesUrl(base, edition.day))}`,
    },
    { type: "section", format: "plain", text: editorialLine(numbers) },
    ...front.map((item) => story(item)),
    ...(briefs.length
      ? [
          { type: "section", format: "markdown", text: "**In brief**" } as TeamChatBlock,
          ...briefs.map((item) => story(item, true)),
        ]
      : []),
    { type: "divider" },
    {
      type: "context",
      format: "markdown",
      text: `Yesterday: ${metricsLine(numbers).replace(/ the day before$/, "")}`,
    },
    people("Top queryers", numbers.topQueryers),
    people("Top contributors", numbers.topContributors),
  ];
  return {
    text: `${edition.title}, daily edition: ${editorialLine(numbers)}`,
    blocks,
  };
}

function htmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const EMAIL_BACKGROUND = "#f3f2ee";
const EMAIL_FOREGROUND = "#171612";
const EMAIL_MUTED = "#5c5b56";
const EMAIL_PRIMARY = "#9c44a5";
const EMAIL_SERIF = "Merriweather,Georgia,'Times New Roman',serif";
const EMAIL_RULE = `1px solid ${EMAIL_FOREGROUND}`;
const EMAIL_SMALL_CAPS =
  "font-size:11px;line-height:1.4;letter-spacing:1px;text-transform:uppercase";
const EMAIL_NIGHT_HIGHLIGHT = "#2f2e2a";
const EMAIL_NIGHT = [
  ".background{background-color:#201f1c!important}",
  ".foreground{color:#e9e8e3!important}",
  ".muted{color:#a6a59f!important}",
  ".primary{color:#d68bdc!important}",
  ".rule{border-color:#e9e8e3!important}",
  `.groove{box-shadow:inset 1px 1px 0 rgba(0,0,0,0.6),inset 2px 2px 0 ${EMAIL_NIGHT_HIGHLIGHT},inset -1px -1px 0 ${EMAIL_NIGHT_HIGHLIGHT},inset -2px -2px 0 rgba(0,0,0,0.4)!important}`,
  `.key{box-shadow:5px 5px 12px rgba(0,0,0,0.55),-5px -5px 12px ${EMAIL_NIGHT_HIGHLIGHT}!important}`,
  ".masthead{filter:invert(1) hue-rotate(180deg)}",
].join("");
const EMAIL_DARK_MODE = `:root{color-scheme:light dark}@media (prefers-color-scheme:dark){${EMAIL_NIGHT}}`;

/** The same newspaper presentation Hosted Braino established: masthead,
 * dateline, lead and secondary stories, briefs, numbers and ranked people.
 * It is deliberately inline-styled so Gmail and Outlook preserve it. */
export function renderTimesEmail(
  edition: TimesEdition,
  baseUrl: string,
  numbers: TimesEditionNumbers,
  timeZone = "UTC",
  mastheadUrl?: string,
  subscription?: TimesSubscriptionLinks,
): { subject: string; text: string; html: string; headers?: Record<string, string> } {
  const [lead, ...rest] = edition.stories.slice(0, 3);
  const briefs = edition.stories.slice(3, 8);
  const date = editionDate(edition, timeZone);
  const base = baseUrl.replace(/\/+$/, "");
  const story = (item: TimesStory, size?: "lead" | "brief") => {
    const byline = item.by
      ? `<p class="muted" style="margin:4px 0 0;font-size:13px;color:${EMAIL_MUTED}">By ${htmlText(actorName(item.by))}</p>`
      : "";
    const ruled = size === undefined;
    const font = size === "lead" ? 26 : size === "brief" ? 15 : 19;
    const below = size === "brief" ? 14 : 20;
    return `<div${ruled ? ' class="rule"' : ""} style="margin:0 0 ${below}px${ruled ? `;padding-top:12px;border-top:${EMAIL_RULE}` : ""}">
      <p class="muted" style="margin:0 0 6px;${EMAIL_SMALL_CAPS};color:${EMAIL_MUTED}">${htmlText(capitalize(item.nodeType))} · <a href="${htmlText(`${base}/${item.collectionHandle}`)}" class="primary" style="color:${EMAIL_PRIMARY};text-decoration:none">${htmlText(item.collectionHandle)}</a></p>
      <p style="margin:0;font-size:${font}px;line-height:1.25;font-weight:700"><a href="${htmlText(item.url)}" class="foreground" style="color:${EMAIL_FOREGROUND};text-decoration:none">${htmlText(item.headline)}</a></p>
      ${byline}
      ${size !== "brief" && item.takeaway ? `<p style="margin:8px 0 0">${htmlText(item.takeaway)}</p>` : ""}
    </div>`;
  };
  const heading = (text: string) =>
    `<p class="rule" style="margin:24px 0 8px;padding-top:8px;border-top:${EMAIL_RULE};${EMAIL_SMALL_CAPS};font-weight:700">${htmlText(text)}</p>`;
  const actorList = (rows: TimesActorCount[]) =>
    rows.length
      ? `<ul style="margin:0 0 16px;padding-left:20px">${rows
          .slice(0, 10)
          .map((row) => `<li>${htmlText(actorName(row))}: ${count(row.count)}</li>`)
          .join("")}</ul>`
      : '<p style="margin:0 0 16px">None yesterday.</p>';
  const integrationList = numbers.topIntegrations.length
    ? `<ul style="margin:0 0 16px;padding-left:20px">${numbers.topIntegrations
        .slice(0, 10)
        .map((row) => `<li>${htmlText(row.name)}: ${count(row.count)}</li>`)
        .join("")}</ul>`
    : '<p style="margin:0 0 16px">None yesterday.</p>';
  const stats = [
    [count(numbers.queries), numbers.queries === 1 ? "query" : "queries"],
    [count(numbers.writes), numbers.writes === 1 ? "write" : "writes"],
    [count(numbers.imports), numbers.imports === 1 ? "import" : "imports"],
    [formatTokens(numbers.searchedTokens), "tokens searched"],
  ];
  const statsHtml = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px"><tr>${stats
    .map(
      ([value, label]) =>
        `<td style="padding:0 24px 0 0;vertical-align:top"><div style="font-size:24px;font-weight:700;line-height:1.2">${value}</div><div class="muted" style="color:${EMAIL_MUTED}">${label}</div></td>`,
    )
    .join("")}</tr></table>`;
  const editionUrl = timesUrl(base, edition.day);
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>${EMAIL_DARK_MODE}</style></head>
<body class="background" style="margin:0;padding:0;background-color:${EMAIL_BACKGROUND}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${EMAIL_BACKGROUND}" class="background" style="background-color:${EMAIL_BACKGROUND}"><tr><td style="padding:40px 16px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" class="groove" style="width:100%;max-width:600px;margin:0 auto;border-radius:12px;box-shadow:inset 1px 1px 0 rgba(23,22,18,.2),inset 2px 2px 0 #fff,inset -1px -1px 0 #fff,inset -2px -2px 0 rgba(23,22,18,.13)"><tr><td class="foreground" style="padding:32px 28px;font-family:${EMAIL_SERIF};font-size:15px;line-height:1.6;color:${EMAIL_FOREGROUND}">
<p style="margin:0 0 24px"><a href="${htmlText(base)}"><img src="${htmlText(`${base}/logo.png`)}" alt="Braino" width="120" height="30" border="0" style="display:block;width:120px;height:30px;color:${EMAIL_PRIMARY}"></a></p>
${
  mastheadUrl
    ? `<img src="${htmlText(mastheadUrl)}" alt="${htmlText(edition.title)}" width="544" class="masthead" style="display:block;width:100%;max-width:544px;height:auto;margin:0 auto 8px;border:0;font-size:32px;font-weight:700;text-align:center;color:${EMAIL_FOREGROUND}">`
    : `<h1 style="margin:0 0 8px;text-align:center;font-family:${EMAIL_SERIF};font-size:42px;line-height:1.1">${htmlText(edition.title)}</h1>`
}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;border-top:${EMAIL_RULE};border-bottom:3px double ${EMAIL_FOREGROUND}"><tr><td style="padding:6px 0;${EMAIL_SMALL_CAPS};text-align:left">Daily edition</td><td style="padding:6px 0;${EMAIL_SMALL_CAPS};text-align:center">${htmlText(date)}</td><td style="padding:6px 0;${EMAIL_SMALL_CAPS};text-align:right">Braino</td></tr></table>
<p style="margin:0 0 20px">${htmlText(editorialLine(numbers))}</p>
${lead ? story(lead, "lead") : '<p style="margin:32px 0;text-align:center;font-size:20px">Nothing on the front page that day.</p>'}
${rest.map((item) => story(item)).join("")}
${briefs.length ? `${heading("In brief")}${briefs.map((item) => story(item, "brief")).join("")}` : ""}
${heading("Yesterday in this workspace")}${statsHtml}
${heading("Top queryers")}${actorList(numbers.topQueryers)}
${heading("Top contributors")}${actorList(numbers.topContributors)}
${heading("Top integrations")}${integrationList}
<p style="margin:24px 0 16px"><a href="${htmlText(editionUrl)}" class="key" style="display:inline-block;padding:10px 16px;border-radius:6px;background-color:${EMAIL_PRIMARY};color:#fff;text-decoration:none;font-weight:700;box-shadow:5px 5px 12px rgba(23,22,18,.11),-5px -5px 12px #fff">Read it on the web</a></p>
<p class="muted" style="margin:32px 0 0;font-size:12px;color:${EMAIL_MUTED}">${htmlText(edition.title)} is printed by Braino.${
    subscription
      ? ` You get it ${subscription.setting === "daily" ? "every day" : "every Monday"}. <a href="${htmlText(subscription.switchUrl)}" class="primary" style="color:${EMAIL_PRIMARY}">${subscription.setting === "daily" ? "Switch to weekly" : "Switch to daily"}</a> · <a href="${htmlText(subscription.unsubscribeUrl)}" class="primary" style="color:${EMAIL_PRIMARY}">Unsubscribe</a>`
      : ""
  }</p>
</td></tr></table></td></tr></table></body></html>`;
  const storyText = (item: TimesStory, brief = false) =>
    [
      item.headline,
      ...(item.by ? [`By ${actorName(item.by)}`] : []),
      ...(!brief && item.takeaway ? [item.takeaway] : []),
      `${capitalize(item.nodeType)} · ${item.collectionHandle}: ${item.url}`,
    ].join("\n");
  const text = [
    `${edition.title}\nDaily edition · ${date}`,
    editorialLine(numbers),
    ...edition.stories.slice(0, 3).map((item) => storyText(item)),
    ...(briefs.length ? ["In brief", ...briefs.map((item) => storyText(item, true))] : []),
    `Yesterday in this workspace\n${metricsLine(numbers).replace(/ the day before$/, "")}`,
    `Top queryers\n${numbers.topQueryers.length ? numbers.topQueryers.map((row) => `- ${actorName(row)}: ${count(row.count)}`).join("\n") : "None yesterday."}`,
    `Top contributors\n${numbers.topContributors.length ? numbers.topContributors.map((row) => `- ${actorName(row)}: ${count(row.count)}`).join("\n") : "None yesterday."}`,
    `Top integrations\n${numbers.topIntegrations.length ? numbers.topIntegrations.map((row) => `- ${row.name}: ${count(row.count)}`).join("\n") : "None yesterday."}`,
    `Read it on the web: ${editionUrl}`,
    ...(subscription
      ? [
          `You get ${edition.title} ${subscription.setting === "daily" ? "every day" : "every Monday"}. ${subscription.setting === "daily" ? "Switch to weekly" : "Switch to daily"}: ${subscription.switchUrl}\nUnsubscribe: ${subscription.unsubscribeUrl}`,
        ]
      : []),
  ].join("\n\n");
  return {
    subject: `${edition.title} · ${date}`,
    text: `${text}\n`,
    html,
    // A mail client's own unsubscribe button POSTs to the link (RFC 8058).
    ...(subscription
      ? {
          headers: {
            "List-Unsubscribe": `<${subscription.unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        }
      : {}),
  };
}

/** Tries per destination and edition. A send that fails this often is not
 * going to work today, and an undelivered edition keeps a hosted Braino awake. */
export const TIMES_DELIVERY_ATTEMPTS = 5;

/** A short reason safe to store and log: the plugin's code and status, never
 * its message, which can carry an address. */
function deliveryFailure(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const { code } = error;
    const status = "status" in error ? error.status : undefined;
    if (typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code))
      return typeof status === "number" && Number.isInteger(status) ? `${code}:${status}` : code;
  }
  return "delivery_failed";
}

async function claimDelivery(
  client: PoolClient,
  input: {
    workspaceId: string;
    day: string;
    transport: "email" | "team_chat";
    recipient: string;
    at: Date;
  },
): Promise<boolean> {
  const claimed = await client.query(
    `INSERT INTO times_deliveries
       (workspace_id, cadence, edition_day, transport, recipient, attempts, attempted_at)
     VALUES ($1, 'daily', $2::date, $3, $4, 1, $5)
     ON CONFLICT (workspace_id, cadence, edition_day, transport, recipient)
     DO UPDATE SET attempts = times_deliveries.attempts + 1,
                   attempted_at = EXCLUDED.attempted_at,
                   last_error = NULL
       WHERE times_deliveries.delivered_at IS NULL
         AND times_deliveries.attempts < $6
         AND (times_deliveries.attempted_at IS NULL
              OR times_deliveries.attempted_at <= EXCLUDED.attempted_at - interval '5 minutes')
     RETURNING recipient`,
    [
      input.workspaceId,
      input.day,
      input.transport,
      input.recipient,
      input.at.toISOString(),
      TIMES_DELIVERY_ATTEMPTS,
    ],
  );
  return claimed.rows.length > 0;
}

async function finishDelivery(
  client: PoolClient,
  input: {
    workspaceId: string;
    day: string;
    transport: "email" | "team_chat";
    recipient: string;
    at: Date;
    externalId?: string;
    failure?: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE times_deliveries
        SET delivered_at = CASE WHEN $6::text IS NULL THEN $5::timestamptz END,
            external_id = CASE WHEN $6::text IS NULL THEN $7::text END,
            last_error = $6::text
      WHERE workspace_id = $1 AND cadence = 'daily' AND edition_day = $2::date
        AND transport = $3 AND recipient = $4`,
    [
      input.workspaceId,
      input.day,
      input.transport,
      input.recipient,
      input.at.toISOString(),
      input.failure ?? null,
      input.externalId ?? null,
    ],
  );
}

/** Deliver today's already-published edition through the workspace's installed
 * transports. Successful destinations are idempotent across scheduler ticks;
 * failed ones become retryable after five minutes, up to
 * TIMES_DELIVERY_ATTEMPTS tries, and report why they failed. */
export async function deliverDueTimesEdition(
  client: PoolClient,
  input: {
    workspaceId: string;
    at: Date;
    baseUrl: string;
    email: TimesEmailTransport | null;
    teamChat: TimesTeamChatTransport | null;
    encryptionKey?: string;
  },
): Promise<{ delivered: number; failed: number; reasons?: string[] }> {
  const workspace = await client.query<{ name: string; times_timezone: string }>(
    "SELECT name, times_timezone FROM workspaces WHERE id = $1",
    [input.workspaceId],
  );
  const workspaceRow = workspace.rows[0];
  if (!workspaceRow) return { delivered: 0, failed: 0 };
  const day = editionDay(input.at, workspaceRow.times_timezone);
  const found = await client.query<{ published_at: Date | string; stories: TimesStory[] }>(
    `SELECT published_at, stories
       FROM times_editions
      WHERE workspace_id = $1 AND cadence = 'daily' AND edition_day = $2::date`,
    [input.workspaceId, day],
  );
  const row = found.rows[0];
  if (!row) return { delivered: 0, failed: 0 };
  const edition: TimesEdition = {
    day,
    title: `The ${workspaceRow.name} Times`,
    publishedAt: new Date(row.published_at).toISOString(),
    stories: row.stories,
  };
  const numbers = await loadTimesNumbers(client, {
    workspaceId: input.workspaceId,
    publishedAt: new Date(row.published_at),
    timeZone: workspaceRow.times_timezone,
    member: true,
  });
  const mastheadUrl = input.encryptionKey
    ? timesMastheadUrl(input.baseUrl, edition.title, input.encryptionKey)
    : undefined;
  // Each member's copy carries their own links to switch or unsubscribe.
  const emailFor = (member: { user_id: string; digest: string }) =>
    renderTimesEmail(
      edition,
      input.baseUrl,
      numbers,
      workspaceRow.times_timezone,
      mastheadUrl,
      input.encryptionKey && (member.digest === "daily" || member.digest === "weekly")
        ? timesSubscriptionLinks(
            input.baseUrl,
            member.digest,
            timesSubscriptionToken(
              { workspaceId: input.workspaceId, userId: member.user_id },
              input.encryptionKey,
            ),
          )
        : undefined,
    );
  const teamChatMessage = renderTimesTeamChat(
    edition,
    input.baseUrl,
    numbers,
    workspaceRow.times_timezone,
  );
  let delivered = 0;
  let failed = 0;
  const reasons = new Set<string>();

  if (input.email) {
    const members = await client.query<{ user_id: string; email: string; digest: string }>(
      `SELECT u.id AS user_id, u.email, wu.digest
         FROM workspace_users wu
         JOIN users u ON u.id = wu.user_id
        WHERE wu.workspace_id = $1 AND u.deactivated_at IS NULL
          AND coalesce(u.email, '') <> '' AND wu.digest <> 'off'
        ORDER BY u.id`,
      [input.workspaceId],
    );
    for (const member of members.rows) {
      if (!cadenceDue(member.digest, input.at, workspaceRow.times_timezone)) continue;
      if (
        !(await claimDelivery(client, {
          workspaceId: input.workspaceId,
          day,
          transport: "email",
          recipient: member.user_id,
          at: input.at,
        }))
      )
        continue;
      try {
        const receipt = await input.email.send({
          to: [member.email],
          ...emailFor(member),
        });
        await finishDelivery(client, {
          workspaceId: input.workspaceId,
          day,
          transport: "email",
          recipient: member.user_id,
          at: input.at,
          externalId: receipt.externalId,
        });
        delivered += 1;
      } catch (error) {
        const failure = deliveryFailure(error);
        await finishDelivery(client, {
          workspaceId: input.workspaceId,
          day,
          transport: "email",
          recipient: member.user_id,
          at: input.at,
          failure,
        });
        reasons.add(`email ${failure}`);
        failed += 1;
      }
    }
  }

  if (
    input.teamChat &&
    (await claimDelivery(client, {
      workspaceId: input.workspaceId,
      day,
      transport: "team_chat",
      recipient: TIMES_TEAM_CHAT_CHANNEL,
      at: input.at,
    }))
  ) {
    try {
      const { channels } = await input.teamChat.connect({
        introductionChannel: TIMES_TEAM_CHAT_CHANNEL,
      });
      const channel = channels.find((c) => c.name === TIMES_TEAM_CHAT_CHANNEL);
      if (!channel) throw new Error(`The team chat has no #${TIMES_TEAM_CHAT_CHANNEL} channel.`);
      const receipt = await input.teamChat.send({
        target: { kind: "channel", id: channel.id },
        ...teamChatMessage,
      });
      await finishDelivery(client, {
        workspaceId: input.workspaceId,
        day,
        transport: "team_chat",
        recipient: TIMES_TEAM_CHAT_CHANNEL,
        at: input.at,
        externalId: receipt.externalId,
      });
      delivered += 1;
    } catch (error) {
      const failure = deliveryFailure(error);
      await finishDelivery(client, {
        workspaceId: input.workspaceId,
        day,
        transport: "team_chat",
        recipient: TIMES_TEAM_CHAT_CHANNEL,
        at: input.at,
        failure,
      });
      reasons.add(`team_chat ${failure}`);
      failed += 1;
    }
  }

  return { delivered, failed, ...(reasons.size ? { reasons: [...reasons] } : {}) };
}

export async function latestTimesEditionDay(
  client: PoolClient,
  workspaceId: string,
): Promise<string | null> {
  const result = await client.query<{ day: string | Date | null }>(
    `SELECT max(edition_day)::text AS day FROM times_editions
      WHERE workspace_id = $1 AND cadence = 'daily'`,
    [workspaceId],
  );
  return result.rows[0]?.day ? String(result.rows[0].day) : null;
}

async function loadTimesNumbers(
  client: PoolClient,
  input: { workspaceId: string; publishedAt: Date; timeZone: string; member: boolean },
): Promise<TimesEditionNumbers> {
  const start = timesPeriodStart(input.publishedAt, input.timeZone);
  const usage = input.member
    ? await readWorkspaceUsage(client, input.workspaceId, {
        start,
        end: input.publishedAt,
      })
    : (
        await client.query<{ queries: number; writes: number; imports: number }>(
          `WITH allowed AS (
             SELECT id FROM collections
              WHERE workspace_id = $1 AND visibility = 'public' AND deleted_at IS NULL
           )
           SELECT
             (SELECT count(*)::int FROM query_events q
               WHERE q.collection_id IN (SELECT id FROM allowed)
                 AND q.at >= $2 AND q.at < $3) AS queries,
             (SELECT count(*)::int FROM activity_writes w
               WHERE w.collection_id IN (SELECT id FROM allowed)
                 AND w.at >= $2 AND w.at < $3) AS writes,
             (SELECT count(*)::int FROM imported_items i
               WHERE i.collection_id IN (SELECT id FROM allowed)
                 AND i.at >= $2 AND i.at < $3) AS imports`,
          [input.workspaceId, start.toISOString(), input.publishedAt.toISOString()],
        )
      ).rows[0];
  const pullRequests = (
    await client.query<{ agent: number; via_braino: number }>(
      `SELECT count(*)::int AS agent,
              count(*) FILTER (WHERE v.went_through_braino)::int AS via_braino
         FROM github_pull_request_verdicts v
         JOIN github_connections g ON g.id = v.connection_id
         JOIN collections c ON c.id = g.pull_requests_collection_id
        WHERE c.workspace_id = $1 AND v.created_at >= $2 AND v.created_at < $3
          AND ($4::boolean OR (c.visibility = 'public' AND c.deleted_at IS NULL))`,
      [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
    )
  ).rows[0];
  const queryActors = await client.query<{
    username: string | null;
    name: string | null;
    source: string;
    metadata: Record<string, unknown> | null;
    count: number;
  }>(
    `WITH allowed AS (
       SELECT id FROM collections
        WHERE workspace_id = $1 AND visibility = 'public' AND deleted_at IS NULL
     )
     SELECT u.username, u.name, q.source, q.metadata, count(*)::int AS count
       FROM query_events q
       JOIN users u ON u.id = q.actor
      WHERE q.workspace_id = $1 AND q.at >= $2 AND q.at < $3
        AND ($4::boolean OR q.collection_id IN (SELECT id FROM allowed))
      GROUP BY u.username, u.name, q.source, q.metadata`,
    [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
  );
  const writeActors = await client.query<{
    username: string | null;
    name: string | null;
    source: string;
    metadata: Record<string, unknown> | null;
    count: number;
  }>(
    `SELECT u.username, u.name, cs.source, cs.metadata, count(*)::int AS count
       FROM changesets cs
       JOIN collections c ON c.id = cs.collection_id
       JOIN users u ON u.id = cs.actor
      WHERE c.workspace_id = $1 AND cs.recorded_at >= $2 AND cs.recorded_at < $3
        AND cs.source <> 'import'
        AND ($4::boolean OR (c.visibility = 'public' AND c.deleted_at IS NULL))
        AND NOT EXISTS (
          SELECT 1 FROM node_versions v
           WHERE v.tx_id = cs.tx_id AND v.entity_type = 'policy'
        )
      GROUP BY u.username, u.name, cs.source, cs.metadata`,
    [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
  );
  const actors = (
    rows: {
      username: string | null;
      name: string | null;
      source: string;
      metadata: Record<string, unknown> | null;
      count: number;
    }[],
  ): TimesActorCount[] => {
    const merged = new Map<string, TimesActorCount>();
    for (const row of rows) {
      if (!row.username) continue;
      const via = agentName(row.source, row.metadata);
      const key = `${row.username}\u0000${via ?? ""}`;
      const current = merged.get(key);
      if (current) current.count += Number(row.count);
      else
        merged.set(key, {
          username: row.username,
          name: row.name,
          via,
          count: Number(row.count),
        });
    }
    return [...merged.values()]
      .sort(
        (left, right) => right.count - left.count || left.username.localeCompare(right.username),
      )
      .slice(0, 10);
  };
  const searched = (
    await client.query<{ tokens: number }>(
      `SELECT coalesce(sum(
          CASE WHEN coalesce(metadata->>'searched_tokens', '') ~ '^[0-9]+$'
               THEN (metadata->>'searched_tokens')::bigint ELSE 0 END
        ), 0)::float8 AS tokens
         FROM query_events q
        WHERE q.workspace_id = $1 AND q.at >= $2 AND q.at < $3
          AND ($4::boolean OR q.collection_id IN (
            SELECT id FROM collections
             WHERE workspace_id = $1 AND visibility = 'public' AND deleted_at IS NULL
          ))`,
      [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
    )
  ).rows[0];
  const integrations = await client.query<{ integration: string; count: number }>(
    `SELECT i.integration, count(*)::int AS count
       FROM imported_items i
       JOIN collections c ON c.id = i.collection_id
      WHERE c.workspace_id = $1 AND i.at >= $2 AND i.at < $3
        AND ($4::boolean OR (c.visibility = 'public' AND c.deleted_at IS NULL))
      GROUP BY i.integration
      ORDER BY count(*) DESC, i.integration
      LIMIT 10`,
    [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
  );
  const decisions = (
    await client.query<{ added: number; superseding: number }>(
      `SELECT count(*)::int AS added,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM edges e
                 WHERE e.from_id = n.id AND e.edge_type = 'replaces'
                   AND e.lifecycle <> 'retired'
              ))::int AS superseding
         FROM nodes n
         JOIN collections c ON c.id = n.collection_id
        WHERE c.workspace_id = $1 AND n.node_type = 'decision'
          AND n.lifecycle <> 'retired' AND n.created_at >= $2 AND n.created_at < $3
          AND ($4::boolean OR (c.visibility = 'public' AND c.deleted_at IS NULL))`,
      [input.workspaceId, start.toISOString(), input.publishedAt.toISOString(), input.member],
    )
  ).rows[0];
  const integrationName = (value: string) =>
    ({ github: "GitHub", slack: "Slack", notion: "Notion", "google-drive": "Google Drive" })[
      value
    ] ?? capitalize(value.replaceAll("-", " "));
  return {
    queries: Number(usage?.queries ?? 0),
    writes: Number(usage?.writes ?? 0),
    imports: Number(usage?.imports ?? 0),
    searchedTokens: Number(searched?.tokens ?? 0),
    agentPullRequests: Number(pullRequests?.agent ?? 0),
    viaBraino: Number(pullRequests?.via_braino ?? 0),
    decisions: Number(decisions?.added ?? 0),
    supersedingDecisions: Number(decisions?.superseding ?? 0),
    topQueryers: actors(queryActors.rows),
    topContributors: actors(writeActors.rows),
    topIntegrations: integrations.rows.map((row) => ({
      name: integrationName(row.integration),
      count: Number(row.count),
    })),
  };
}

export async function loadTimesEdition(
  client: PoolClient,
  input: { workspaceId: string; day: string; userId: string | null },
): Promise<TimesEditionRead> {
  const workspace = await client.query<{
    name: string;
    times_public: boolean;
    times_timezone: string;
  }>("SELECT name, times_public, times_timezone FROM workspaces WHERE id = $1", [
    input.workspaceId,
  ]);
  const workspaceRow = workspace.rows[0];
  if (!workspaceRow) return { kind: "missing" };
  const member = input.userId
    ? (
        await client.query(
          "SELECT 1 FROM workspace_users WHERE workspace_id = $1 AND user_id = $2",
          [input.workspaceId, input.userId],
        )
      ).rows.length > 0
    : false;
  if (!member && !workspaceRow.times_public) return { kind: "hidden" };
  const edition = await client.query<{
    edition_day: string | Date;
    published_at: Date | string;
    stories: TimesStory[];
  }>(
    `SELECT edition_day, published_at, stories
       FROM times_editions
      WHERE workspace_id = $1 AND cadence = 'daily' AND edition_day = $2::date`,
    [input.workspaceId, input.day],
  );
  const editionRow = edition.rows[0];
  if (!editionRow) return { kind: "missing" };
  const publishedAt = new Date(editionRow.published_at);
  let stories = editionRow.stories;
  if (!member) {
    const publicCollections = await client.query<{ id: string }>(
      `SELECT id FROM collections
        WHERE workspace_id = $1 AND visibility = 'public' AND deleted_at IS NULL`,
      [input.workspaceId],
    );
    const allowed = new Set(publicCollections.rows.map((collection) => collection.id));
    stories = stories.filter((story) => allowed.has(story.collectionId));
  }
  stories = stories.slice(0, TIMES_FRONT_PAGE_STORIES);
  return {
    kind: "edition",
    public: workspaceRow.times_public,
    day:
      typeof editionRow.edition_day === "string"
        ? editionRow.edition_day.slice(0, 10)
        : editionRow.edition_day.toISOString().slice(0, 10),
    title: `The ${workspaceRow.name} Times`,
    publishedAt: publishedAt.toISOString(),
    stories,
    numbers: await loadTimesNumbers(client, {
      workspaceId: input.workspaceId,
      publishedAt,
      timeZone: workspaceRow.times_timezone,
      member,
    }),
  };
}
