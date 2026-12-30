// `braino connect <workspace> [--host <url>]` (Mutay, 2026-12-03: "one command
// adds Braino, with its hooks, to every agent on this computer"). It signs
// the person in once through the browser (Braino's device authorization,
// RFC 8628), asks Braino what to set up (POST /api/v1/workspaces/<w>/connect.json),
// and sets up the agents (./agents.mjs):
//
//   A personal workspace: for every project. The hook script and the
//   workspace go in ~/.braino, and the own settings of each agent on this
//   computer name them.
//   A team's workspace: for the project the command runs in (its git
//   checkout), in files the team commits: .braino/hook.mjs, .braino/workspace
//   and every agent's project settings, as Braino's pull request offers them,
//   since a teammate may use an agent this computer doesn't have (Mutay,
//   2026-12-03). Teammates who pull them only sign in.
//
// It says what changed: an agent set up already says so, and it asks for a
// commit only when the project's files changed. A file it can't merge into
// (VS Code's may hold comments) it leaves alone, printing what to add by hand.
//
// Either way the hook token Braino made for this computer goes in
// ~/.braino/hook-tokens.json, out of every project, where the hook finds it
// (./hook.mjs readOwnHookToken). Connecting another project of a
// workspace this computer has a token for asks nothing: the command remembers
// whether each workspace is personal in ~/.braino/cli.json, with the OAuth
// client it registered for each Braino. No dependencies; Node 18 or later.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { AGENTS, brainoFiles } from "./agents.mjs";

const DEFAULT_HOST = "https://braino.xyz";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const USAGE = `Usage: braino connect <workspace> [--host <url>] [--no-browser]

Adds Braino, with its hooks, to every agent on this computer: for every
project when the workspace is yours alone, or for this project when it is a
team's. Copy the command from your workspace's Connect your agents page.`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  let host = DEFAULT_HOST;
  let workspace = null;
  let browser = true;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--no-browser") browser = false;
    else if (rest[i] === "--host") host = rest[++i] ?? host;
    else if (rest[i].startsWith("--host=")) host = rest[i].slice("--host=".length);
    else if (!workspace) workspace = rest[i];
  }
  return { command, workspace, host: host.replace(/\/+$/, ""), browser };
}

export async function main(argv, deps = {}) {
  const { command, workspace, host, browser } = parseArgs(argv);
  const say = deps.say ?? ((line) => console.log(line));
  if (command !== "connect" || !workspace) {
    say(USAGE);
    return command === "--help" || command === "help" ? 0 : 1;
  }
  try {
    await connect({ workspace, host, ...(browser ? {} : { open: () => {} }), ...deps, say });
    return 0;
  } catch (error) {
    if (error instanceof TypeError && error.message === "fetch failed") {
      const code = error.cause?.code;
      const target = new URL(host).hostname || "Braino";
      say(
        `\nCould not reach ${target}${code ? ` (${code})` : ""}. Check your connection and try again.`,
      );
    } else {
      say(`\n${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function writePrivateJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** A folder as the person knows it: under ~ when it is in their home folder. */
function shown(dir, home) {
  const inside = relative(home, dir);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? join("~", inside) : dir;
}

/** The git checkout the command runs in, or the folder itself. */
function projectRoot(cwd) {
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  return git.status === 0 && git.stdout.trim()
    ? { root: git.stdout.trim(), git: true }
    : { root: resolve(cwd), git: false };
}

/** What to add by hand, indented under the line that asks for it. */
const indented = (text) =>
  text
    .trimEnd()
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");

function openBrowser(url) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(command, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // The address is printed for whoever can't open it here.
  }
}

async function postJson(fetchImpl, url, body, headers = {}) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

/** POST a form, as OAuth's endpoints take one (RFC 8628 §3.1). */
async function postForm(fetchImpl, url, fields) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, json };
}

/** The OAuth client this computer registered with this Braino, registering it the first time. */
async function clientFor(host, state, fetchImpl) {
  const known = state.clients?.[host];
  if (known) return known;
  const { status, json } = await postJson(fetchImpl, `${host}/oauth/register`, {
    client_name: "Braino CLI",
    software_id: "braino-cli",
    redirect_uris: ["urn:ietf:wg:oauth:2.0:oob"],
    grant_types: [DEVICE_GRANT, "refresh_token"],
    token_endpoint_auth_method: "none",
  });
  if (status >= 300 || !json.client_id) {
    throw new Error(`Braino at ${host} didn't register this computer (${status}).`);
  }
  state.clients = { ...state.clients, [host]: json.client_id };
  return json.client_id;
}

/** Sign in through the browser, once: Braino's device authorization. */
export async function signIn({ host, state, fetchImpl, say, open, sleep }) {
  const client_id = await clientFor(host, state, fetchImpl);
  const start = await postForm(fetchImpl, `${host}/oauth/device_authorization`, { client_id });
  if (start.status >= 300) {
    // A client this Braino forgot: register again next time.
    if (start.status === 401) delete state.clients[host];
    throw new Error(`Braino at ${host} didn't start the sign-in (${start.status}).`);
  }
  const { device_code, user_code, verification_uri, verification_uri_complete } = start.json;
  let interval = Number(start.json.interval) || 5;
  say(`Opening your browser to sign in to Braino. Code: ${user_code}`);
  say(`If it doesn't open, go to ${verification_uri} and enter the code.`);
  open(verification_uri_complete ?? verification_uri);
  const deadline = Date.now() + (Number(start.json.expires_in) || 900) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval * 1000);
    const poll = await fetchImpl(`${host}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: DEVICE_GRANT, device_code, client_id }),
    });
    const json = await poll.json().catch(() => ({}));
    if (poll.ok && json.access_token) return json;
    if (json.error === "slow_down") interval += 5;
    // Braino forgot the code before the clock here ran out: the same timeout.
    else if (json.error === "expired_token") break;
    else if (json.error !== "authorization_pending") {
      throw new Error(
        json.error === "access_denied"
          ? "You didn't allow Braino on this computer, so nothing changed."
          : `The sign-in stopped: ${json.error_description ?? json.error ?? poll.status}.`,
      );
    }
  }
  throw new Error("The sign-in timed out, so nothing changed. Run the command again.");
}

/** Revoke the sign-in's tokens once the hook token is made: the agents sign in on their own. */
async function forget(host, tokens, client_id, fetchImpl) {
  for (const token of [tokens.refresh_token, tokens.access_token].filter(Boolean)) {
    await fetchImpl(`${host}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, client_id }),
    }).catch(() => {});
  }
}

export async function connect({
  workspace,
  host,
  cwd = process.cwd(),
  home = homedir(),
  env = process.env,
  platform = process.platform,
  fetchImpl = fetch,
  say = (line) => console.log(line),
  open = openBrowser,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  run = runQuietly,
}) {
  const own = join(home, ".braino");
  const statePath = join(own, "cli.json");
  const tokensPath = join(own, "hook-tokens.json");
  const state = readJson(statePath, {});
  const tokens = readJson(tokensPath, {});
  const url = `${host}/workspaces/${workspace}`;
  let known = state.workspaces?.[url];

  if (!known || !tokens[workspace]) {
    const signedIn = await signIn({ host, state, fetchImpl, say, open, sleep });
    const answer = await postJson(
      fetchImpl,
      `${host}/api/v1/workspaces/${encodeURIComponent(workspace)}/connect.json`,
      { label: hostname().replace(/\.local$/, "") },
      { authorization: `Bearer ${signedIn.access_token}` },
    );
    await forget(host, signedIn, state.clients[host], fetchImpl);
    if (answer.status >= 300) {
      writePrivateJson(statePath, state);
      throw new Error(answer.json.error ?? `Braino refused (${answer.status}).`);
    }
    known = { personal: answer.json.personal === true, mcp: answer.json.mcp };
    state.workspaces = { ...state.workspaces, [url]: known };
    tokens[workspace] = answer.json.hook_token;
    writePrivateJson(tokensPath, tokens);
    writePrivateJson(statePath, state);
    say("Signed in.");
  }

  const scope = known.personal ? "user" : "project";
  const { root, git } = scope === "project" ? projectRoot(cwd) : { root: own, git: false };
  const mcp = known.mcp ?? `${host}/mcp`;
  const hook =
    scope === "project" ? "node .braino/hook.mjs" : `node ${JSON.stringify(join(own, "hook.mjs"))}`;

  const script = await fetchImpl(`${host}/agents/braino-hook.mjs`);
  if (!script.ok)
    throw new Error(`Braino at ${host} didn't send its hook script (${script.status}).`);
  // Paths are the project's, or the home folder's for a person's own settings.
  const at = (path) => (isAbsolute(path) ? path : join(scope === "project" ? root : home, path));
  const read = (path) => (existsSync(at(path)) ? readFileSync(at(path), "utf8") : null);
  const write = (file) => {
    mkdirSync(dirname(at(file.path)), { recursive: true });
    writeFileSync(at(file.path), file.text);
  };
  const braino = brainoFiles({ url, hookScript: await script.text(), read });
  for (const file of braino) write(file);

  // A team's project gets every agent's settings, as Braino's pull request
  // offers them: a teammate may use an agent this computer doesn't have. A
  // person's own settings, only for the agents on this computer.
  const agents =
    scope === "project" ? AGENTS : AGENTS.filter((agent) => agent.found({ home, env }));
  if (agents.length === 0) {
    say("No agents found on this computer: Claude Code, Codex, Cursor, VS Code or Gemini CLI.");
    say(`Add Braino in your agent by its address instead: ${mcp}`);
    return { scope, root, agents: [] };
  }
  say(
    scope === "project"
      ? `Setting up Braino in ${shown(root, home)} for ${workspace}, for every agent:`
      : `Setting up Braino for every project, with ${workspace}:`,
  );
  const results = [];
  let changed = braino.length > 0;
  for (const agent of agents) {
    const entries = agent.files({ scope, mcp, hook, read, platform, env });
    const files = entries.filter((entry) => !entry.skipped);
    for (const file of files) write(file);
    for (const [command, args] of agent.commands?.({ scope, mcp, env, read }) ?? [])
      run(command, args);
    changed ||= files.length > 0;
    results.push({ id: agent.id, written: files.map((file) => file.path) });
    const name = agent.name.padEnd(12);
    const note = agent.note?.({ scope });
    if (files.length > 0) say(`  ✓ ${name} Braino added${note ? ` — ${note}` : ""}`);
    else if (entries.length === files.length) say(`  ✓ ${name} already set up`);
    for (const skipped of entries.filter((entry) => entry.skipped)) {
      say(`  ✗ ${name} ${skipped.skipped}. Add this to it yourself:`);
      say(indented(skipped.add));
    }
  }
  if (!changed) say("Nothing to change: Braino was set up here already.");
  if (changed && scope === "project" && git) {
    say("Commit .braino and the agents' settings so your team's agents have Braino here too.");
  }
  const where = scope === "project" ? "in this project" : "in your agent";
  say(
    `Start a new chat ${where}. If you're setting up your workspace, send the message shown in Braino. Choose Allow if prompted.`,
  );
  return { scope, root, agents: results };
}

/** Run a command quietly; whether it succeeded. */
function runQuietly(command, args) {
  const result = spawnSync(command, args, {
    stdio: "ignore",
    shell: process.platform === "win32",
  });
  return result.status === 0;
}
