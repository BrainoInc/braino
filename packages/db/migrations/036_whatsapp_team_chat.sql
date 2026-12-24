-- Señor Braino in WhatsApp (product decision_01MAM59AC31H251VTREQ00GWB8,
-- security decision_01MAM59YEV5YZT0KPK8PW5G0GN): Braino's own WhatsApp number
-- sits in a group, and the group is tied to this Braino by a one-time code.

-- The code an owner was given and has yet to post in the group. One at a time
-- per workspace; the row goes away when the group is tied or the code expires.
-- The gateway secret is sealed with the instance's encryption key.
CREATE TABLE IF NOT EXISTS whatsapp_pairings (
  workspace_id          text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  pairing_id            text NOT NULL,
  gateway_secret_sealed text NOT NULL,
  code                  text NOT NULL,
  number                text NOT NULL,
  expires_at            timestamptz NOT NULL,
  created_by_user_id    text NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now()
);

-- Who a chat sender is, for a provider that gives no email to match on.
-- `provider` is the plugin's id. A member writes this row themselves, by
-- sending their personal code from the chat account it then names.
CREATE TABLE IF NOT EXISTS team_chat_identities (
  workspace_id     text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  external_user_id text NOT NULL,
  user_id          text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, provider, external_user_id)
);
CREATE INDEX IF NOT EXISTS team_chat_identities_user_idx
  ON team_chat_identities (workspace_id, provider, user_id);

-- A member's personal code, stored only as a digest, good once.
CREATE TABLE IF NOT EXISTS team_chat_link_codes (
  code_digest  text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider     text NOT NULL,
  user_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_chat_link_codes_user_idx
  ON team_chat_link_codes (workspace_id, provider, user_id);
