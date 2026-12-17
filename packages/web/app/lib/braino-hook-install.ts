// What a project does to run the Braino hook (the braino package's hook.mjs): save the
// script, then name it in the client's hooks. The /agents page shows these
// with Copy buttons, and the hook-token page shows them beside a newly minted
// token (lib/hook-tokens.server hookTokenInstallHint), the script first.
// Claude Code's settings also allow Braino's tools, so neither a prompt nor
// auto mode's check stops their calls for whoever works in the project
// (2026-10-21: auto mode stopped a new member's braino_brief). GitHub Copilot
// and Cursor name it in hook files of their own, which their cloud agents
// run from the repository (Alexander, 2026-11-04, "Find options more reliable
// than agents.md"): Copilot's events don't name themselves, so each passes
// its name; Cursor's do.

import { msg } from "@braino/shared/i18n";

export const BRAINO_HOOK_PATH = "/agents/braino-hook.mjs";

/** The Claude Code permission rule that allows every tool of the Braino MCP server. */
export const CLAUDE_CODE_BRAINO_RULE = "mcp__braino";

/** The command that saves the hook script in a project, or saves it again over an old copy. */
export function saveHookScript(baseUrl: string): string {
  return `mkdir -p .braino && curl -fsSL ${baseUrl.replace(/\/+$/, "")}${BRAINO_HOOK_PATH} -o .braino/hook.mjs`;
}

/**
 * The command that turns on the commit gate in a checkout: it saves the
 * script outside the repository, so a cloud environment's setup script can
 * run it for every task, and installs the commit-msg git hook that stops a
 * commit showing no Braino brief once, with a brief on it (the braino package's hook.mjs).
 * It names Braino, or the workspace when there is one: run in the folder
 * above an environment's checkouts, it covers each of them and leaves there
 * Braino's section in AGENTS.md and that workspace, for a task that starts
 * in that folder and so reads no repository's AGENTS.md (Alexander,
 * 2026-11-12, "Stop Codex Cloud tasks skipping Braino").
 */
export function commitGateCommand(baseUrl: string, workspaceHandle?: string): string {
  const host = baseUrl.replace(/\/+$/, "");
  const where = workspaceHandle ? `${host}/workspaces/${workspaceHandle}` : host;
  return `mkdir -p ~/.braino && curl -fsSL ${host}${BRAINO_HOOK_PATH} -o ~/.braino/hook.mjs && node ~/.braino/hook.mjs install-commit-gate ${where}`;
}

export interface HookInstallSnippet {
  /** Marked with `msg` where it has words to translate (/agents shows it with
   *  `t`); a client and its file read the same in every language. */
  title: string;
  text: string;
}

export function hookInstallSnippets(baseUrl: string): HookInstallSnippet[] {
  const host = baseUrl.replace(/\/+$/, "");
  const command = "node .braino/hook.mjs";
  return [
    {
      title: msg("Save the script in the project"),
      text: saveHookScript(host),
    },
    {
      title: "Claude Code: .claude/settings.json",
      text: JSON.stringify(
        {
          permissions: { allow: [CLAUDE_CODE_BRAINO_RULE] },
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
            PostModelSwitch: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
            UserPromptSubmit: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
            PreToolUse: [
              {
                matcher: "Edit|Write|MultiEdit",
                hooks: [{ type: "command", command, timeout: 15 }],
              },
            ],
          },
        },
        null,
        2,
      ),
    },
    {
      title: "Codex: .codex/hooks.json",
      text: JSON.stringify(
        {
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
            UserPromptSubmit: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
            PreToolUse: [{ hooks: [{ type: "command", command, timeout: 15 }] }],
          },
        },
        null,
        2,
      ),
    },
    {
      title: "GitHub Copilot: .github/hooks/braino.json",
      text: JSON.stringify(
        {
          version: 1,
          hooks: Object.fromEntries(
            ["sessionStart", "postToolUse", "agentStop"].map((event) => [
              event,
              [{ type: "command", bash: `${command} copilot ${event}`, timeoutSec: 15 }],
            ]),
          ),
        },
        null,
        2,
      ),
    },
    {
      title: "Cursor: .cursor/hooks.json",
      text: JSON.stringify(
        {
          version: 1,
          hooks: Object.fromEntries(
            ["sessionStart", "beforeSubmitPrompt", "postToolUse", "stop"].map((event) => [
              event,
              [{ command: `${command} cursor`, timeout: 15 }],
            ]),
          ),
        },
        null,
        2,
      ),
    },
    {
      title: "Gemini CLI: .gemini/settings.json",
      text: JSON.stringify(
        {
          hooks: {
            SessionStart: [
              { hooks: [{ name: "braino", type: "command", command, timeout: 15000 }] },
            ],
            BeforeAgent: [
              { hooks: [{ name: "braino", type: "command", command, timeout: 15000 }] },
            ],
            BeforeModel: [
              { hooks: [{ name: "braino", type: "command", command, timeout: 15000 }] },
            ],
          },
        },
        null,
        2,
      ),
    },
  ];
}
