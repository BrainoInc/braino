import { connectorPlugin } from "@braino/connector-plugins";
import { withClient } from "@braino/db";
import {
  answerWorkspaceQuestion,
  deliverDueTimesEdition,
  getSingleWorkspaceState,
  listConnectorConnectionsDue,
  pluginHostConnectionFromEnv,
  processNextTeamChatEvent,
  publishDueTimesEdition,
  purgeExpiredDeletedCollections,
  resolveTeamChatInstallation,
  resolveWorkspaceChatProvider,
  resolveWorkspaceEmailPlugin,
  resolveWorkspaceEmbeddingProvider,
  resolveWorkspaceTeamChatPlugin,
  syncConnectorConnection,
} from "@braino/host";
import { listPluginCollectionGrants, syncPluginCollection } from "@braino/host/marketplace";
import {
  configuredCollectionRelationshipModel,
  sweepCollectionRelationships,
  syncQueuedEmbeddings,
  syncRetrievalSourceBatch,
} from "@braino/index";
import { QdrantVectorStore } from "@braino/index/qdrant-vector-store";

const pollMs = Number(process.env.BRAINO_TIMES_POLL_MS ?? 60_000);
if (!Number.isFinite(pollMs) || pollMs < 1_000) {
  throw new Error("BRAINO_TIMES_POLL_MS must be at least 1000 milliseconds.");
}
const teamChatPollMs = Number(process.env.BRAINO_TEAM_CHAT_POLL_MS ?? 1_000);
if (!Number.isFinite(teamChatPollMs) || teamChatPollMs < 250) {
  throw new Error("BRAINO_TEAM_CHAT_POLL_MS must be at least 250 milliseconds.");
}

const connectorSyncMs = Number(process.env.BRAINO_CONNECTOR_SYNC_MS ?? 60 * 60_000);
if (!Number.isFinite(connectorSyncMs) || connectorSyncMs < 60_000) {
  throw new Error("BRAINO_CONNECTOR_SYNC_MS must be at least 60000 milliseconds.");
}

const baseUrl = (process.env.BRAINO_PUBLIC_HOST ?? "http://localhost:3000").replace(/\/+$/, "");
let publishing = false;
let indexing = false;
let answeringTeamChat = false;

async function publish() {
  if (publishing) return;
  publishing = true;
  try {
    const state = await withClient(getSingleWorkspaceState);
    if (!state.initialized) return;
    const result = await withClient(async (client) => {
      const encryptionKey = required("DOCO_ENCRYPTION_KEY");
      const at = new Date();
      const connection = {
        workspaceId: state.workspace.id,
        encryptionKey,
        host: pluginHostConnection(),
      };
      const [chat, email, teamChat] = await Promise.all([
        resolveWorkspaceChatProvider(client, connection),
        resolveWorkspaceEmailPlugin(client, connection),
        resolveWorkspaceTeamChatPlugin(client, connection),
      ]);
      const edition = await publishDueTimesEdition(client, {
        workspaceId: state.workspace.id,
        at,
        baseUrl,
        chat,
      });
      const delivery = await deliverDueTimesEdition(client, {
        workspaceId: state.workspace.id,
        at,
        baseUrl,
        email,
        teamChat,
        encryptionKey,
      });
      return { edition, delivery };
    });
    if (result.edition)
      console.log(
        `[times] published ${result.edition.day} with ${result.edition.stories.length} stories`,
      );
    if (result.delivery.delivered > 0 || result.delivery.failed > 0) {
      console.log(
        `[times] delivered ${result.delivery.delivered}, failed ${result.delivery.failed}`,
      );
    }
  } catch (error) {
    console.error("[times] publication failed", error);
  } finally {
    publishing = false;
  }
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function pluginHostConnection() {
  const connection = pluginHostConnectionFromEnv(process.env);
  if (!connection) throw new Error("The plugin host is not configured.");
  return connection;
}

function qdrantStore() {
  const url = process.env.QDRANT_URL?.trim();
  if (!url) return null;
  const apiKey = process.env.QDRANT_API_KEY?.trim();
  return new QdrantVectorStore({
    url,
    ...(apiKey ? { apiKey } : {}),
    collection: "braino_embeddings",
    dimensions: 1536,
    timeoutMs: 15_000,
  });
}

const vectorStore = qdrantStore();

async function indexRetrieval() {
  if (indexing || !vectorStore) return;
  indexing = true;
  try {
    const state = await withClient(getSingleWorkspaceState);
    if (!state.initialized) return;
    const report = await withClient(async (client) => {
      const provider = await resolveWorkspaceEmbeddingProvider(client, {
        workspaceId: state.workspace.id,
        encryptionKey: required("DOCO_ENCRYPTION_KEY"),
        host: pluginHostConnection(),
      });
      if (!provider) return null;

      let indexed = 0;
      for (let batch = 0; batch < 10; batch++) {
        const current = await syncRetrievalSourceBatch(client, {
          embeddingProvider: provider,
          limit: 50,
        });
        indexed += current.indexed;
        if (current.exhausted) break;
      }

      let projected = 0;
      for (let batch = 0; batch < 10; batch++) {
        const current = await syncQueuedEmbeddings(client, vectorStore, { batchSize: 256 });
        projected += current.processed;
        if (current.exhausted) break;
      }
      return { indexed, projected, modelId: provider.modelId };
    });
    if (report && (report.indexed > 0 || report.projected > 0)) {
      console.log(
        `[retrieval] indexed ${report.indexed}, projected ${report.projected} with ${report.modelId}`,
      );
    }
  } catch (error) {
    console.error("[retrieval] indexing failed", error);
  } finally {
    indexing = false;
  }
}

async function drainTeamChat() {
  if (answeringTeamChat) return;
  answeringTeamChat = true;
  try {
    const state = await withClient(getSingleWorkspaceState);
    if (!state.initialized) return;
    await withClient(async (client) => {
      const connection = {
        workspaceId: state.workspace.id,
        encryptionKey: required("DOCO_ENCRYPTION_KEY"),
        host: pluginHostConnection(),
      };
      const chat = await resolveWorkspaceChatProvider(client, connection);
      if (!chat) return;

      for (let count = 0; count < 10; count++) {
        const result = await processNextTeamChatEvent(client, {
          answer: ({ workspaceId, userId, question }) =>
            answerWorkspaceQuestion(client, {
              workspaceId,
              userId,
              question,
              baseUrl,
              chat,
            }),
          // WhatsApp gives no email, so an unknown sender is told where to
          // get the personal code that ties their account to them.
          identityUrl: `${baseUrl}/whatsapp`,
          // Answer through the chat the question came in on: Slack or WhatsApp.
          send: async ({ installationId, message }) => {
            const teamChat = await resolveTeamChatInstallation(client, {
              ...connection,
              installationId,
            });
            if (!teamChat) {
              throw new Error("The team-chat installation changed while processing an event.");
            }
            return teamChat.send(message);
          },
        });
        if (result === "empty") break;
      }
    });
  } catch (error) {
    console.error("[team-chat] event processing failed", error);
  } finally {
    answeringTeamChat = false;
  }
}

let syncingPlugins = false;
async function syncMarketplace() {
  if (syncingPlugins) return;
  syncingPlugins = true;
  try {
    const grants = await withClient((client) => listPluginCollectionGrants(client));
    for (const grant of grants) {
      try {
        await syncPluginCollection(withClient, grant, {
          host: pluginHostConnection(),
          encryptionKey: required("DOCO_ENCRYPTION_KEY"),
        });
      } catch (error) {
        console.error(
          "[marketplace] collection sync failed",
          grant.connectionId,
          error instanceof Error ? error.name : "error",
        );
      }
    }
  } catch (error) {
    console.error("[marketplace] could not list grants", error);
  } finally {
    syncingPlugins = false;
  }
}

// Built-in connectors (Slack, Notion, Google Drive) sync again on their own
// once their last sync is older than BRAINO_CONNECTOR_SYNC_MS (an hour by
// default), as hosted Braino's mirror crons do; the Sync button still syncs
// at once. One at a time, oldest first.
let resyncing = false;
async function resyncConnectors() {
  if (resyncing) return;
  resyncing = true;
  try {
    const state = await withClient(getSingleWorkspaceState);
    if (!state.initialized) return;
    const due = await withClient((client) =>
      listConnectorConnectionsDue(client, {
        workspaceId: state.workspace.id,
        staleBefore: new Date(Date.now() - connectorSyncMs),
      }),
    );
    for (const connection of due) {
      try {
        const synced = await syncConnectorConnection(withClient, {
          connectionId: connection.id,
          encryptionKey: required("DOCO_ENCRYPTION_KEY"),
          adapter: connectorPlugin(connection.provider).adapter,
        });
        console.log(
          `[connectors] synced ${connection.provider}: ${synced.created} created, ${synced.updated} updated, ${synced.retired} retired`,
        );
      } catch (error) {
        console.error(
          "[connectors] sync failed",
          connection.id,
          error instanceof Error ? error.name : "error",
        );
      }
    }
  } catch (error) {
    console.error("[connectors] could not list connectors", error);
  } finally {
    resyncing = false;
  }
}

// How the workspace's collections relate (sweepCollectionRelationships): a
// bounded batch a minute, as hosted Braino's collection-graph cron runs it,
// when a relationship model is configured (OPENROUTER_API_KEY).
const relationshipModel = configuredCollectionRelationshipModel();
let sweeping = false;
async function sweepRelationships() {
  if (sweeping || !relationshipModel) return;
  sweeping = true;
  try {
    const result = await withClient((client) =>
      sweepCollectionRelationships(client, { model: relationshipModel, limit: 1 }),
    );
    if (result.processed > 0 || result.failures.length > 0) {
      console.log(
        `[relationships] processed ${result.processed}, accepted ${result.accepted}, rejected ${result.rejected}, failed ${result.failures.length}`,
      );
    }
  } catch (error) {
    console.error("[relationships] sweep failed", error);
  } finally {
    sweeping = false;
  }
}

const marketplaceInterval = setInterval(syncMarketplace, 15 * 60_000);
const connectorInterval = setInterval(resyncConnectors, 5 * 60_000);
const relationshipInterval = setInterval(sweepRelationships, 60_000);

// A deleted collection is kept 30 days (DELETED_COLLECTION_RETENTION_DAYS),
// then purged for good with everything in it. Hosted Braino runs the same
// sweep from a cron (routes/admin.purge-deleted-collections.tsx).
let purgingCollections = false;
async function purgeDeletedCollections() {
  if (purgingCollections) return;
  purgingCollections = true;
  try {
    const { purged } = await purgeExpiredDeletedCollections();
    if (purged.length > 0) {
      console.log(`[collections] purged ${purged.length} deleted collection(s)`);
    }
  } catch (error) {
    console.error("[collections] purge failed", error);
  } finally {
    purgingCollections = false;
  }
}
const purgeInterval = setInterval(purgeDeletedCollections, 60 * 60_000);
await publish();
await purgeDeletedCollections();
await indexRetrieval();
await drainTeamChat();
const timesInterval = setInterval(publish, pollMs);
const retrievalInterval = setInterval(
  indexRetrieval,
  Number(process.env.BRAINO_RETRIEVAL_POLL_MS ?? 60_000),
);
const teamChatInterval = setInterval(drainTeamChat, teamChatPollMs);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    clearInterval(marketplaceInterval);
    clearInterval(connectorInterval);
    clearInterval(relationshipInterval);
    clearInterval(purgeInterval);
    clearInterval(timesInterval);
    clearInterval(retrievalInterval);
    clearInterval(teamChatInterval);
    process.exit(0);
  });
}
