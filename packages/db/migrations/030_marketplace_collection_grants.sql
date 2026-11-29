-- A marketplace import uses the connector's existing identity ledger and sync lease.
ALTER TABLE connector_connections
  ADD COLUMN IF NOT EXISTS plugin_installation_id text,
  DROP CONSTRAINT IF EXISTS connector_connections_collection_id_key,
  DROP CONSTRAINT IF EXISTS connector_connections_provider_source_id_key,
  DROP CONSTRAINT IF EXISTS connector_connections_workspace_id_provider_key,
  DROP CONSTRAINT IF EXISTS connector_connections_provider_check;
ALTER TABLE connector_connections ADD CONSTRAINT connector_plugin_workspace_fk
  FOREIGN KEY (workspace_id, plugin_installation_id)
  REFERENCES plugin_installations(workspace_id, id) ON DELETE CASCADE;
ALTER TABLE connector_connections ADD CONSTRAINT connector_provider_kind
  CHECK (plugin_installation_id IS NOT NULL OR provider IN ('notion','slack','google_drive'));
CREATE UNIQUE INDEX connector_native_source ON connector_connections(provider, source_id)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX connector_native_workspace ON connector_connections(workspace_id, provider)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX connector_native_collection ON connector_connections(collection_id)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX connector_plugin_grant ON connector_connections(plugin_installation_id, collection_id)
  WHERE plugin_installation_id IS NOT NULL;
