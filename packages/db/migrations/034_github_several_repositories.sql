-- A workspace brings several GitHub repositories: one connection each, all
-- filling the workspace's GitHub issues, pull requests and codebase
-- collections (Mutay, 2026-12-14).
ALTER TABLE github_connections
  DROP CONSTRAINT IF EXISTS github_connections_workspace_id_key;
CREATE INDEX IF NOT EXISTS github_connections_workspace_idx
  ON github_connections (workspace_id);
