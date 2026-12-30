// Made-up data for workspace-move.test.ts: a workspace with at least one row
// in every table that moves, and in every table that stays for a reason of
// its own, so a second workspace seeded the same way shows what must not leak.

/** People every seeded workspace shares or leaves out. Seed once. */
export const sharedPeopleSql = `
INSERT INTO users (id, username, name, email, password_hash, data, superadmin) VALUES
  ('user_both', 'both', 'In Both', 'both@example.test', 'scrypt$both$hash', '{"theme":"dark"}', true),
  ('user_stranger', 'stranger', 'A Stranger', 'stranger@example.test', 'scrypt$stranger$hash', '{}', false);
INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES
  ('client_shared', 'Claude Code', ARRAY['http://127.0.0.1/callback']);
INSERT INTO plugin_artifacts (digest, component) VALUES
  ('sha256:${"a".repeat(64)}', '\\x0061736d');
INSERT INTO perspectives (id, slug, kind, name) VALUES
  ('perspective_shared', 'shared-list', 'list', 'Shared list');
`;

/** One workspace named after `x`, with rows everywhere. */
export function workspaceSql(x: string): string {
  const ws = `workspace_${x}`;
  const owner = `user_${x}_owner`;
  const writer = `user_${x}_writer`;
  const former = `user_${x}_former`;
  const guest = `user_${x}_guest`;
  const records = `collection_${x}_records`;
  const code = `collection_${x}_code`;
  const slack = `collection_${x}_slack`;
  const notion = `collection_${x}_notion`;
  const drive = `collection_${x}_drive`;
  const digest = `sha256:${"a".repeat(64)}`;
  return `
INSERT INTO users (id, username, name, email, github_login, password_hash, data, superadmin, public_profile) VALUES
  ('${owner}', '${x}-owner', 'Owner of ${x}', 'owner@${x}.test', '${x}-owner-gh', 'scrypt$${x}$owner', '{"locale":"en"}', true, true),
  ('${writer}', '${x}-writer', 'Writer of ${x}', 'writer@${x}.test', NULL, NULL, '{}', false, false),
  -- Left the workspace; history still names them.
  ('${former}', '${x}-former', 'Former of ${x}', 'former@${x}.test', '${x}-former-gh', 'scrypt$${x}$former', '{"private":"yes"}', false, true),
  -- Granted one collection only.
  ('${guest}', '${x}-guest', 'Guest of ${x}', 'guest@${x}.test', NULL, 'scrypt$${x}$guest', '{}', false, false);

INSERT INTO workspaces (id, handle, name, constitution) VALUES ('${ws}', '${x}', '${x} Studio', 'Write it down.');
INSERT INTO workspace_users (workspace_id, user_id, role, write_types) VALUES
  ('${ws}', '${owner}', 'owner', ARRAY['*']), ('${ws}', '${writer}', 'writer', ARRAY['decision']),
  ('${ws}', 'user_both', 'reader', ARRAY[]::text[]);
INSERT INTO workspace_onboarding (workspace_id, user_id, joined_as) VALUES ('${ws}', '${owner}', 'creator');

INSERT INTO collections (id, handle, owner_id, workspace_id, visibility, goal, data, deleted_at) VALUES
  ('${records}', '${x}-records', '${ws}', '${ws}', 'public', 'Decisions.', '{"name":"Records"}', NULL),
  ('${code}', '${x}-code', '${ws}', '${ws}', 'private', '', '{}', NULL),
  ('${slack}', '${x}-slack', '${ws}', '${ws}', 'private', '', '{}', NULL),
  ('${notion}', '${x}-notion', '${ws}', '${ws}', 'private', '', '{}', NULL),
  ('${drive}', '${x}-drive', '${ws}', '${ws}', 'private', '', '{}', NULL),
  ('collection_${x}_gone', '${x}-gone-deleted-1', '${ws}', '${ws}', 'private', '', '{}', now());
INSERT INTO collection_users (collection_id, user_id, role) VALUES ('${records}', '${guest}', 'reader');
INSERT INTO collection_summaries (collection_id, workspace_id, source_version, summary_version, model_id, digest)
  VALUES ('${records}', '${ws}', 'v1', 'v1', 'claude', 'A summary.');
INSERT INTO collection_summary_failures (collection_id, error) VALUES ('${code}', 'timed out');
INSERT INTO collection_relationships (id, workspace_id, from_collection_id, to_collection_id, relationship_type, confidence, evidence)
  VALUES ('colrel_${x}', '${ws}', '${code}', '${records}', 'implements', 0.75, '[]');
INSERT INTO collection_relationship_failures (workspace_id, error) VALUES ('${ws}', 'model unavailable');
INSERT INTO collection_tokens (collection_id, source, tokens) VALUES ('${records}', 'records', 9007199254740993);
INSERT INTO collection_perspectives (collection_id, perspective_id, attached_by_user)
  VALUES ('${records}', 'perspective_shared', '${owner}');
INSERT INTO access_requests (id, collection_id, requester_id, requested_role, status, decided_by)
  VALUES ('accreq_${x}_collection', '${records}', '${guest}', 'writer', 'approved', '${owner}');
INSERT INTO access_requests (id, workspace_id, requester_id, requested_role)
  VALUES ('accreq_${x}_workspace', '${ws}', '${writer}', 'owner');
INSERT INTO account_links (id, token_hash, kind, workspace_id, email, role, created_by_user_id, expires_at)
  VALUES ('link_${x}', 'hash-${x}', 'workspace_invitation', '${ws}', 'new@${x}.test', 'writer', '${owner}', now() + interval '7 days');

INSERT INTO policies (id, collection_id, data) VALUES ('policy_${x}', '${records}', '{"kind":"suggestion","text":"Cite."}');
INSERT INTO nodes (id, collection_id, node_type, prose, proposer_id, extra) VALUES
  ('decision_${x}_1', '${records}', 'decision', E'Ship on Fridays.\\nSee https://example.test/${x} and src/app.ts', '${former}', '{"title":"Ship"}'),
  ('decision_${x}_2', '${records}', 'decision', 'Use "quotes", back\\\\slashes and ünïcödé 🐇.', '${owner}', '{"n":null}'),
  ('log_${x}_1', '${records}', 'log', '', NULL, '{}');
INSERT INTO edges (id, collection_id, edge_type, from_id, from_node_type, to_id, to_node_type)
  VALUES ('edge_${x}_1', '${records}', 'supports', 'decision_${x}_1', 'decision', 'decision_${x}_2', 'decision');
INSERT INTO changesets (collection_id, actor, source, reason, metadata)
  VALUES ('${records}', '${former}', 'mcp', 'First.', 'null'), ('${records}', '${owner}', 'ui', NULL, '{"agent":"claude-code"}');
INSERT INTO node_versions (entity_id, entity_type, version, op, payload, tx_id, actor, this_hash)
  SELECT 'decision_${x}_1', 'decision', row_number() OVER (ORDER BY tx_id), 'create', '{"prose":"Ship"}', tx_id, actor, 'hash'
    FROM changesets WHERE collection_id = '${records}';
INSERT INTO edge_versions (entity_id, entity_type, version, op, payload, tx_id)
  SELECT 'edge_${x}_1', 'supports', 1, 'create', '{}', min(tx_id) FROM changesets WHERE collection_id = '${records}';
INSERT INTO audit_events (event_id, at, by_user, collection_id, workspace_id, entity_type, entity_id, op, after_json)
  VALUES ('event_${x}_1', '2026-11-30 23:59:59.123456+00', '${former}', '${records}', '${ws}', 'decision', 'decision_${x}_1', 'entity.create', '{"a":1}');
INSERT INTO query_events (actor, workspace_id, collection_id, source, metadata)
  VALUES ('${writer}', '${ws}', '${records}', 'mcp', '{"searched_tokens":12}'), (NULL, '${ws}', NULL, 'ui', NULL);
INSERT INTO agent_results (id, actor, tool, query, result_ids, source, context)
  VALUES ('result_${x}_1', '${writer}', 'braino_brief', 'what ships', ARRAY['decision_${x}_1'], 'mcp', '{"model":"none","workspace_id":"${ws}"}');
INSERT INTO activity_days (collection_id, workspace_id, day, log, n, last_at)
  VALUES ('${records}', '${ws}', '2026-12-01', 'writes', 3, '2026-12-01 10:00+00'), ('${records}', '${ws}', '2026-12-01', 'queries', 1, '2026-12-01 11:00+00');
INSERT INTO node_ranks (node_id, rank) VALUES ('decision_${x}_1', 0.1), ('decision_${x}_2', 1e-9);
INSERT INTO entity_fts_nodes (entity_id, collection_id, node_type, summary, body)
  VALUES ('decision_${x}_1', '${records}', 'decision', 'Ship', 'Ship on Fridays.');
INSERT INTO workspace_operations (user_id, workspace_id, kind, operation_id) VALUES ('${writer}', '${ws}', 'query', 'op_${x}_1');

INSERT INTO embeddings (collection_id, source, entity_id, chunk_index, model_id, content_hash, chunk_text, embedding) VALUES
  ('${records}', 'node', 'decision_${x}_1', 0, 'voyage-4', 'h1', 'Ship on Fridays.', '{0.1,-0.25,3.4028235e38,1.17549435e-38}'),
  ('${records}', 'node', 'decision_${x}_2', 0, 'voyage-4', 'h2', 'Use quotes.', NULL);
INSERT INTO retrieval_documents (id, collection_id, source, external_id, content_hash) VALUES ('rdoc_${x}', '${records}', 'node', 'decision_${x}_1', 'h');
INSERT INTO retrieval_chunks (id, collection_id, document_id, chunk_index, text, content_hash) VALUES ('rchunk_${x}', '${records}', 'rdoc_${x}', 0, 'Ship on Fridays.', 'h');
INSERT INTO retrieval_entities (id, collection_id, entity_type, name, normalized_name) VALUES
  ('rent_${x}_1', '${records}', 'concept', 'Friday', 'friday'), ('rent_${x}_2', '${records}', 'concept', 'Ship', 'ship');
INSERT INTO retrieval_mentions (collection_id, entity_id, chunk_id) VALUES ('${records}', 'rent_${x}_1', 'rchunk_${x}');
INSERT INTO retrieval_relations (id, collection_id, from_entity_id, to_entity_id, relation_type, fact, source_chunk_id)
  VALUES ('rrel_${x}', '${records}', 'rent_${x}_2', 'rent_${x}_1', 'happens_on', 'Shipping happens on Friday.', 'rchunk_${x}');

INSERT INTO chat_conversations (id, user_id, workspace_id, collection_id, title) VALUES
  ('chat_${x}_1', '${owner}', '${ws}', '${records}', 'About shipping'),
  -- Not about any workspace: stays with the person at the source.
  ('chat_${x}_personal', '${owner}', NULL, NULL, 'Personal');
INSERT INTO chat_messages (id, conversation_id, role, content) VALUES
  ('msg_${x}_1', 'chat_${x}_1', 'user', '[{"type":"text","text":"when do we ship?"}]'),
  ('msg_${x}_personal', 'chat_${x}_personal', 'user', '[]');
INSERT INTO agent_turn_metrics (id, conversation_id, user_id, model, total_ms) VALUES ('turn_${x}_1', 'chat_${x}_1', '${owner}', 'claude', 1200);
INSERT INTO chat_attachments (id, user_id, filename, mime_type, size_bytes, content) VALUES ('att_${x}', '${owner}', 'a.png', 'image/png', 3, '\\x010203');

INSERT INTO times_editions (workspace_id, cadence, edition_day, published_at, stories) VALUES ('${ws}', 'daily', '2026-12-01', now(), '[{"title":"Shipped"}]');
INSERT INTO times_deliveries (workspace_id, cadence, edition_day, transport, recipient) VALUES ('${ws}', 'daily', '2026-12-01', 'email', 'owner@${x}.test');
INSERT INTO silence_alerts (id, workspace_id, user_id, agent, collection_ids, quiet_since, usual) VALUES ('silence_${x}', '${ws}', '${writer}', 'claude-code', ARRAY['${records}'], now(), 4);
INSERT INTO disregarded_agents (workspace_id, user_id, agent) VALUES ('${ws}', '${writer}', 'codex');
INSERT INTO hook_copies (workspace_id, user_id, agent, project) VALUES ('${ws}', '${writer}', 'claude-code', 'app');
INSERT INTO github_authors (workspace_id, login, repo) VALUES ('${ws}', 'octo-${x}', '${x}/app');

INSERT INTO plugin_installations (id, workspace_id, manifest, artifact_digest, created_by_user_id, updated_by_user_id)
  VALUES ('plugin_${x}_github', '${ws}', '{"id":"dev.braino.github"}', '${digest}', '${owner}', '${owner}');
INSERT INTO plugin_installation_secrets (installation_id, name, value_sealed, updated_by_user_id)
  VALUES ('plugin_${x}_github', 'api_key', 'v1.sealed.${x}.secret', '${owner}');
INSERT INTO plugin_event_deliveries (id, workspace_id, installation_id, actor_user_id, external_id, kind, occurred_at)
  VALUES ('pevent_${x}', '${ws}', 'plugin_${x}_github', '${owner}', 'ext-1', 'push', now());
INSERT INTO workspace_model_plugin_selections (workspace_id, capability, installation_id, updated_by_user_id)
  VALUES ('${ws}', 'chat.complete', 'plugin_${x}_github', '${owner}');
INSERT INTO connector_connections (id, workspace_id, provider, source_id, source_name, credential_sealed, collection_id, created_by_user_id, plugin_installation_id)
  VALUES ('conn_${x}', '${ws}', 'linear', 'team-1', 'Linear', 'v1.sealed.${x}.connector', '${records}', '${owner}', 'plugin_${x}_github');
INSERT INTO connector_documents (connection_id, external_id, node_id, seen_run_id) VALUES ('conn_${x}', 'LIN-1', 'log_${x}_1', 'run-1');
INSERT INTO github_connections (id, workspace_id, repository, token_sealed, plugin_installation_id, issues_collection_id, pull_requests_collection_id, code_collection_id, created_by_user_id, webhook_id, webhook_secret_sealed, webhook_url, webhook_created_at)
  VALUES ('ghconn_${x}', '${ws}', '${x}/app', 'v1.sealed.${x}.github', 'plugin_${x}_github', '${records}', '${records}', '${code}', '${owner}', 9007199254740993, 'v1.sealed.${x}.hook', 'https://source.test/api/v1/github/webhooks/ghconn_${x}', now());
INSERT INTO github_pull_request_verdicts (connection_id, pull_number, went_through_braino) VALUES ('ghconn_${x}', 12, true);
INSERT INTO github_webhook_deliveries (connection_id, delivery_id, event, status) VALUES ('ghconn_${x}', 'delivery-1', 'pull_request', 'completed');
INSERT INTO incoming_webhooks (token, collection_id, created_by_user_id, label) VALUES ('whdigest_${x}', '${records}', '${owner}', 'Zapier');
INSERT INTO incoming_webhook_deliveries (webhook_token, idempotency_key, status) VALUES ('whdigest_${x}', 'key-1', 'completed');
UPDATE collections SET data = jsonb_set(data, '{github_integration}', '{"connections":[{"repo":"${x}/app","installation_id":1}]}') WHERE id = '${code}';
INSERT INTO code_files (collection_id, repo, path, sha, size, content) VALUES ('${code}', '${x}/app', 'src/app.ts', 'abc', 12, 'export {};\\n');

INSERT INTO group_chat_installations (id, provider, workspace_id, workspace_name, bot_access_token, installed_by_user_id, braino_workspace_id)
  VALUES ('gci_${x}', 'slack', 'T${x}', '${x} Slack', 'xoxb-${x}-secret', '${owner}', '${ws}');
INSERT INTO group_chat_channel_connections (id, provider, workspace_id, channel_id, target_level, target_id, role, created_by_user_id)
  VALUES ('gcc_${x}', 'slack', 'T${x}', 'C1', 'workspace', '${ws}', 'reader', '${owner}');
INSERT INTO group_chat_user_links (id, provider, workspace_id, chat_user_id, user_id) VALUES ('gcl_${x}', 'slack', 'T${x}', 'U1', '${owner}');
INSERT INTO group_chat_conversations (provider, workspace_id, conversation_id) VALUES ('slack', 'T${x}', 'D1');
INSERT INTO group_chat_mirrors (collection_id, installation_id, team_domain, history_since, consented_by, consented_at)
  VALUES ('${slack}', 'gci_${x}', '${x}', now(), '${owner}', now());
INSERT INTO group_chat_channels (collection_id, channel_id, name) VALUES ('${slack}', 'C1', 'general');
INSERT INTO group_chat_messages (collection_id, channel_id, ts, posted_at, text) VALUES ('${slack}', 'C1', '1700000000.000100', now(), 'hello team');
INSERT INTO group_chat_members (collection_id, chat_user_id) VALUES ('${slack}', 'U1');

INSERT INTO notion_mirrors (collection_id, workspace_id, bot_id, access_token, refresh_token, consented_by, consented_at)
  VALUES ('${notion}', 'notion-ws-${x}', 'bot-${x}', 'secret_notion_${x}', 'refresh_notion_${x}', '${owner}', now());
INSERT INTO notion_pages (collection_id, page_id, object, url, title, markdown) VALUES
  ('${notion}', 'page-1', 'page', 'https://notion.test/1', 'Roadmap', '# Roadmap'), ('${notion}', 'page-2', 'page', 'https://notion.test/2', 'Notes', 'notes');
INSERT INTO notion_links (collection_id, from_page_id, to_page_id) VALUES ('${notion}', 'page-1', 'page-2');
INSERT INTO notion_users (collection_id, user_id) VALUES ('${notion}', 'notion-user-1');

INSERT INTO google_drive_mirrors (collection_id, domain, admin_email, consented_by, consented_at) VALUES ('${drive}', '${x}.test', 'admin@${x}.test', '${owner}', now());
INSERT INTO google_drive_roots (collection_id, root_id, kind, name, reads_as) VALUES ('${drive}', 'root-1', 'drive', 'Shared', 'admin@${x}.test');
INSERT INTO google_drive_files (collection_id, file_id, root_id, kind, mime_type, name, markdown) VALUES
  ('${drive}', 'file-1', 'root-1', 'doc', 'application/vnd.google-apps.document', 'Plan', 'the plan'),
  ('${drive}', 'file-2', 'root-1', 'doc', 'application/vnd.google-apps.document', 'Budget', 'the budget');
INSERT INTO google_drive_links (collection_id, from_file_id, to_file_id) VALUES ('${drive}', 'file-1', 'file-2');

-- What stays at the source.
INSERT INTO passkeys (id, user_id, public_key, aaguid, rp_id) VALUES ('passkey_${x}', '${owner}', '\\x01', 'aaguid', 'source.test');
INSERT INTO authenticator_apps (user_id, secret) VALUES ('${owner}', 'totp-secret-${x}');
INSERT INTO authenticator_recovery_codes (user_id, code_hash) VALUES ('${owner}', 'recovery-${x}');
INSERT INTO oauth_access_tokens (token, client_id, user_id, granted_collection_ids, granted_workspace_ids, expires_at)
  VALUES ('access-digest-${x}', 'client_shared', '${owner}', ARRAY['${records}'], ARRAY['${ws}'], now() + interval '1 hour');
INSERT INTO oauth_refresh_tokens (token, client_id, user_id, granted_collection_ids, granted_workspace_ids, expires_at)
  VALUES ('refresh-digest-${x}', 'client_shared', '${owner}', ARRAY['${records}'], ARRAY['${ws}'], now() + interval '30 days');
INSERT INTO hook_tokens (token, token_sealed, workspace_id, created_by_user_id) VALUES ('hook-digest-${x}', 'v1.sealed.${x}.hooktoken', '${ws}', '${owner}');
INSERT INTO hook_briefings (user_id, agent) VALUES ('${owner}', 'claude-code');
INSERT INTO capture_timings (id, collection_id, entity_type, http_method, total_ms) VALUES ('timing_${x}', '${records}', 'decision', 'POST', 40);
INSERT INTO nps_surveys (id, user_id, score) VALUES ('nps_${x}', '${owner}', 9);
INSERT INTO feedback_reports (id, report_type, created_by) VALUES ('feedback_${x}', 'idea', '${owner}');
`;
}
