-- "Log in with Braino" (decision_01MACH9393GCHD1CE7MZ29QTPZ): a person signs
-- in at the central accounts service and is sent back here with a signed
-- statement of who they are.

-- Which central account a person here is. Written when they join or first
-- sign in that way, and the only thing a later sign-in is matched on: never
-- the email, which a central account may one day change
-- (decision_01MACDX5XH9FQMYJM64QV46M8W). `issuer` is the service that vouched,
-- so another provider's subject is never read as this one's.
CREATE TABLE IF NOT EXISTS external_identities (
  issuer          text NOT NULL,
  subject         text NOT NULL,
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_at       timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at timestamptz,
  PRIMARY KEY (issuer, subject),
  UNIQUE (issuer, user_id)
);

-- A workspace's "Log in with Braino" settings. `enabled` is the owner's
-- switch. The registration (issuer, client id and the client secret, sealed
-- with the instance's encryption key) is what a self-hosted instance got when
-- its owner turned the option on; a deployment that names it in its
-- environment leaves these null. `email_endings` is the owner's standing
-- invite: anyone whose central account's verified email ends in one joins as
-- a reader (decision_01MAC397XWR4P0RWQ400HPWZVF).
CREATE TABLE IF NOT EXISTS central_sign_in (
  workspace_id  text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  enabled       boolean NOT NULL DEFAULT true,
  issuer        text,
  client_id     text,
  client_secret text,
  email_endings text[] NOT NULL DEFAULT ARRAY[]::text[],
  updated_at    timestamptz NOT NULL DEFAULT now()
);
