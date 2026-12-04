-- When the Braino hook last briefed each of a person's agents: the hook names
-- the agent that runs it (agentOf in the braino package's hook.mjs), and the
-- MCP server tells an agent that connects with no briefing in the last day
-- that its hook isn't running (@braino/host hook-briefings). One row per
-- person and agent.
CREATE TABLE IF NOT EXISTS hook_briefings (
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent      text NOT NULL CHECK (agent IN ('claude-code', 'codex', 'cursor', 'copilot', 'gemini')),
  briefed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, agent)
);
