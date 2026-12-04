// The agents Braino sets up, and the files each needs: Braino's MCP server,
// and the Braino hook (./hook.mjs) named in the agent's hooks, in the shapes
// hosted Braino's lib/braino-hook-install.ts shows for setting them up by hand.
//
// Two scopes (Mutay, 2026-12-03): for a personal workspace, the person's own
// settings, so every project has Braino ("user", paths under the home
// folder); for a team's, the project's, in files the team commits, so
// everyone who pulls them has Braino there ("project", paths in the
// project; a path the system names may be absolute). Pure: each agent's `files` turns what the files hold now (`read`,
// null for none) into what they should hold, keeping everything else in
// them, so writing again changes nothing. `braino connect` writes them on a
// computer (./connect.mjs); Braino's GitHub App commits a project's to a
// repository by pull request, for the agents that work there in the cloud.

import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Whether a command is on the PATH. */
export function onPath(command, env = process.env) {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD").split(";") : [""];
  return (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => exts.some((ext) => existsSync(join(dir, `${command}${ext}`))));
}

/** A file's JSON object, or an empty one for none. Throws on a file that isn't a JSON object. */
function parse(text, path) {
  if (text === null || text.trim() === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${path} isn't plain JSON, so Braino left it alone`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} isn't a JSON object, so Braino left it alone`);
  }
  return parsed;
}

/**
 * Merge into a JSON file: its new text, or null when nothing changes. A file
 * that isn't a JSON object (VS Code's may hold comments) is left alone, with
 * what to add to it by hand: what Braino would write in an empty one.
 */
function mergeJson(read, path, merge) {
  const text = read(path);
  let before;
  try {
    before = parse(text, path);
  } catch (error) {
    return { path, skipped: error.message, add: `${JSON.stringify(merge({}), null, 2)}\n` };
  }
  const after = merge(structuredClone(before));
  if (text !== null && JSON.stringify(after) === JSON.stringify(before)) return null;
  return { path, text: `${JSON.stringify(after, null, 2)}\n` };
}

/** Whether an entry of a hooks list already runs the command. */
function runs(entry, command) {
  return JSON.stringify(entry).includes(JSON.stringify(command).slice(1, -1));
}

/** Add an entry to each event's hooks list, unless one already runs the command. */
function addHooks(settings, events, command) {
  settings.hooks = settings.hooks && typeof settings.hooks === "object" ? settings.hooks : {};
  for (const [event, entry] of Object.entries(events)) {
    const list = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    if (!list.some((existing) => runs(existing, command))) list.push(entry);
    settings.hooks[event] = list;
  }
  return settings;
}

/** Claude Code's, Codex's and Gemini CLI's shape: a matcher group holding commands. */
function group(command, extra = {}) {
  return { ...extra, hooks: [{ type: "command", command, timeout: 15 }] };
}

/** Add `[mcp_servers.braino]` to a TOML config that has none. */
function addTomlServer(read, path, url) {
  const text = read(path) ?? "";
  if (/^\[mcp_servers\.braino\]/m.test(text)) return null;
  const gap = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return { path, text: `${text}${gap}[mcp_servers.braino]\nurl = ${JSON.stringify(url)}\n` };
}

/** Where VS Code keeps the person's own settings: under the home folder, or where the system says. */
function vscodeUserDir(platform, env) {
  if (platform === "darwin") return join("Library", "Application Support", "Code", "User");
  if (platform === "win32") {
    return env.APPDATA
      ? join(env.APPDATA, "Code", "User")
      : join("AppData", "Roaming", "Code", "User");
  }
  return env.XDG_CONFIG_HOME
    ? join(env.XDG_CONFIG_HOME, "Code", "User")
    : join(".config", "Code", "User");
}

/**
 * The agents Braino sets up. `found` says whether the agent is on this
 * computer; `files` says what to write (`{ path, text }`, or `{ path,
 * skipped, add }` for a file Braino can't merge into); `commands` what to run
 * for what only the agent may write; `note` what the agent asks of the person.
 */
export const AGENTS = [
  {
    id: "claude-code",
    name: "Claude Code",
    found: ({ home, env }) => onPath("claude", env) || existsSync(join(home, ".claude")),
    files({ scope, mcp, hook, read }) {
      return [
        // The person's own servers live in Claude Code's state file, which only
        // it writes: `commands` adds the server there.
        scope === "project" &&
          mergeJson(read, ".mcp.json", (config) => {
            config.mcpServers = { ...config.mcpServers, braino: { type: "http", url: mcp } };
            return config;
          }),
        mergeJson(read, join(".claude", "settings.json"), (config) => {
          const allow = new Set(config.permissions?.allow ?? []);
          allow.add("mcp__braino");
          config.permissions = { ...config.permissions, allow: [...allow] };
          if (scope === "project") {
            const enabled = new Set(config.enabledMcpjsonServers ?? []);
            enabled.add("braino");
            config.enabledMcpjsonServers = [...enabled];
          }
          return addHooks(
            config,
            {
              SessionStart: group(hook),
              PostModelSwitch: group(hook),
              UserPromptSubmit: group(hook),
              PreToolUse: group(hook, { matcher: "Edit|Write|MultiEdit" }),
            },
            hook,
          );
        }),
      ].filter(Boolean);
    },
    // Unless its state file names Braino already: `claude` is slow to start.
    commands: ({ scope, mcp, env, read }) => {
      if (scope !== "user" || !onPath("claude", env)) return [];
      let state = {};
      try {
        state = JSON.parse(read(".claude.json") ?? "{}");
      } catch {
        // Claude Code says what's wrong with its own file.
      }
      if (state?.mcpServers?.braino?.url === mcp) return [];
      return [["claude", ["mcp", "add", "--scope", "user", "--transport", "http", "braino", mcp]]];
    },
  },
  {
    id: "codex",
    name: "Codex",
    found: ({ home, env }) => onPath("codex", env) || existsSync(join(home, ".codex")),
    files: ({ mcp, hook, read }) =>
      [
        addTomlServer(read, join(".codex", "config.toml"), mcp),
        mergeJson(read, join(".codex", "hooks.json"), (config) =>
          addHooks(
            config,
            { SessionStart: group(hook), UserPromptSubmit: group(hook), PreToolUse: group(hook) },
            hook,
          ),
        ),
      ].filter(Boolean),
    // Codex reads a project's own settings only in a project it trusts, then
    // runs each hook once it is trusted too; it asks for both.
    note: ({ scope }) =>
      scope === "project"
        ? "trust this project in Codex, then Braino's hooks, when it asks"
        : "trust Braino's hooks in Codex when it asks",
  },
  {
    id: "cursor",
    name: "Cursor",
    found: ({ home, env }) =>
      onPath("cursor", env) || onPath("cursor-agent", env) || existsSync(join(home, ".cursor")),
    files({ mcp, hook, read }) {
      const command = `${hook} cursor`;
      return [
        mergeJson(read, join(".cursor", "mcp.json"), (config) => {
          config.mcpServers = { ...config.mcpServers, braino: { url: mcp } };
          return config;
        }),
        mergeJson(read, join(".cursor", "hooks.json"), (config) => {
          config.version = config.version ?? 1;
          return addHooks(
            config,
            Object.fromEntries(
              ["sessionStart", "beforeSubmitPrompt", "postToolUse", "stop"].map((event) => [
                event,
                { command, timeout: 15 },
              ]),
            ),
            command,
          );
        }),
      ].filter(Boolean);
    },
  },
  {
    id: "vscode",
    name: "VS Code",
    found: ({ env }) => onPath("code", env),
    files({ scope, mcp, hook, read, platform = process.platform, env = {} }) {
      const dir = scope === "project" ? ".vscode" : vscodeUserDir(platform, env);
      return [
        mergeJson(read, join(dir, "mcp.json"), (config) => {
          config.servers = { ...config.servers, braino: { type: "http", url: mcp } };
          return config;
        }),
        // Copilot's hooks run from the repository, so only a project has them.
        scope === "project" &&
          mergeJson(read, join(".github", "hooks", "braino.json"), (config) => {
            config.version = config.version ?? 1;
            config.hooks = config.hooks ?? {};
            for (const event of ["sessionStart", "postToolUse", "agentStop"]) {
              const bash = `${hook} copilot ${event}`;
              const list = Array.isArray(config.hooks[event]) ? config.hooks[event] : [];
              if (!list.some((entry) => runs(entry, bash))) {
                list.push({ type: "command", bash, timeoutSec: 15 });
              }
              config.hooks[event] = list;
            }
            return config;
          }),
      ].filter(Boolean);
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    found: ({ home, env }) => onPath("gemini", env) || existsSync(join(home, ".gemini")),
    files({ mcp, hook, read }) {
      const entry = { hooks: [{ name: "braino", type: "command", command: hook, timeout: 15000 }] };
      return [
        mergeJson(read, join(".gemini", "settings.json"), (config) => {
          config.mcpServers = { ...config.mcpServers, braino: { httpUrl: mcp } };
          return addHooks(
            config,
            { SessionStart: entry, BeforeAgent: entry, BeforeModel: entry },
            hook,
          );
        }),
      ].filter(Boolean);
    },
  },
];

/** The hook command a project's settings name: the script it commits. */
export const PROJECT_HOOK = "node .braino/hook.mjs";

/** The workspace and the hook script, in the Braino folder: those that differ from what `read` says is there. */
export function brainoFiles({ url, hookScript, read, dir = ".braino" }) {
  return [
    { path: join(dir, "workspace"), text: `${url}\n` },
    { path: join(dir, "hook.mjs"), text: hookScript },
  ].filter((file) => read(file.path) !== file.text);
}

/**
 * Every agent's files for a team's project, as a repository commits them:
 * the workspace, the hook script, and each agent's settings, merged into what
 * `read` says the repository holds. What Braino's pull request offers, and
 * what `braino connect` writes in a team's project: every agent, since a
 * teammate may use one this computer doesn't have.
 */
export function projectFiles({ url, mcp, hookScript, read }) {
  const files = brainoFiles({ url, hookScript, read });
  const skipped = [];
  for (const agent of AGENTS) {
    for (const file of agent.files({ scope: "project", mcp, hook: PROJECT_HOOK, read })) {
      if (file.skipped) {
        skipped.push({ agent: agent.name, path: file.path, reason: file.skipped, add: file.add });
      } else files.push(file);
    }
  }
  return { files, skipped };
}
