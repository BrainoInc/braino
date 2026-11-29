-- A marketplace import uses the connector's existing identity ledger and sync lease.
ALTER TABLE connector_connections
  ADD COLUMN IF NOT EXISTS plugin_installation_id text,
  DROP CONSTRAINT IF EXISTS connector_connections_collection_id_key,
  DROP CONSTRAINT IF EXISTS connector_connections_provider_source_id_key,
  DROP CONSTRAINT IF EXISTS connector_connections_workspace_id_provider_key,
  DROP CONSTRAINT IF EXISTS connector_connections_provider_check,
  DROP CONSTRAINT IF EXISTS connector_plugin_workspace_fk,
  DROP CONSTRAINT IF EXISTS connector_provider_kind;
ALTER TABLE connector_connections ADD CONSTRAINT connector_plugin_workspace_fk
  FOREIGN KEY (workspace_id, plugin_installation_id)
  REFERENCES plugin_installations(workspace_id, id) ON DELETE CASCADE;
ALTER TABLE connector_connections ADD CONSTRAINT connector_provider_kind
  CHECK (plugin_installation_id IS NOT NULL OR provider IN ('notion','slack','google_drive'));
CREATE UNIQUE INDEX IF NOT EXISTS connector_native_source ON connector_connections(provider, source_id)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS connector_native_workspace ON connector_connections(workspace_id, provider)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS connector_native_collection ON connector_connections(collection_id)
  WHERE plugin_installation_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS connector_plugin_grant ON connector_connections(plugin_installation_id, collection_id)
  WHERE plugin_installation_id IS NOT NULL;

-- Collection consent follows the installation even when a different host API updates it.
CREATE OR REPLACE FUNCTION revoke_expanded_plugin_grants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT ((OLD.manifest->'permissions'->'network') @> (NEW.manifest->'permissions'->'network'))
     OR NOT ((OLD.manifest->'capabilities') @> (NEW.manifest->'capabilities'))
     OR EXISTS (
       SELECT jsonb_object_keys(NEW.manifest->'secretSchema'->'properties')
       EXCEPT SELECT jsonb_object_keys(OLD.manifest->'secretSchema'->'properties')
     ) THEN
    UPDATE connector_connections SET active=false, sync_token=NULL, sync_started_at=NULL
      WHERE plugin_installation_id=NEW.id AND active;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS revoke_expanded_grants ON plugin_installations;
CREATE TRIGGER revoke_expanded_grants AFTER UPDATE OF manifest ON plugin_installations
  FOR EACH ROW WHEN (OLD.manifest IS DISTINCT FROM NEW.manifest)
  EXECUTE FUNCTION revoke_expanded_plugin_grants();
