-- The existing unique (workspace_id, manifest ID) index gives each workspace
-- one vote. Removing the installation removes that vote in the same commit.
ALTER TABLE plugin_installations
  ADD COLUMN IF NOT EXISTS workspace_rating smallint CHECK (workspace_rating BETWEEN 1 AND 5);
CREATE INDEX IF NOT EXISTS plugin_installations_marketplace_id_idx
  ON plugin_installations ((manifest->>'id'));

-- The registry can recognize replicas of the same database without receiving
-- any workspace or user identifiers.
CREATE TABLE IF NOT EXISTS marketplace_statistics_source (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO marketplace_statistics_source (singleton) VALUES (true) ON CONFLICT DO NOTHING;
