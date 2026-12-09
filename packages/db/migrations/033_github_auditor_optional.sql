-- The GitHub auditor (the Braino check, the rejection review and the brief
-- comment) is its own setup, apart from connecting a repository. Repositories
-- connected before this keep the auditor they already had; a repository
-- connected from now on has none until someone sets it up.
ALTER TABLE github_connections
  ADD COLUMN IF NOT EXISTS audit_pull_requests boolean NOT NULL DEFAULT true;
ALTER TABLE github_connections
  ALTER COLUMN audit_pull_requests SET DEFAULT false;
