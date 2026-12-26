// Adding Braino's hook to a repository by pull request, when the repository
// is connected on the GitHub page (Okiemute, 2026-12-25: "Add hooks when the
// GitHub integration is connected"). Cloud agents work in a copy of the
// repository, so Braino and its hooks go in the repository: Braino's GitHub
// App commits what `braino connect` writes in a team's project (the braino
// package's projectFiles: the workspace, the hook script and each agent's
// settings, merged into what the repository holds) to the braino/connect
// branch, and opens a pull request from it, or keeps the one already open.
// Nothing reaches the default branch until a person merges it.
//
// Ported from hosted Braino (lib/connect-repository.server.ts there). Here
// every call goes through the workspace's GitHub plugin to the gateway, which
// holds the App's credentials and lets through only the calls this needs: one
// GraphQL query, then a tree, a commit, a branch and a pull request. The App
// must have granted Contents: write and Pull requests: write; nothing here
// can ask the gateway what it granted, so a refused write is reported as that.

import type { PluginGithubProvider } from "@braino/host";
import { projectFiles } from "braino/agents";
import { MCP_PATH } from "./agent-instructions";
import { HOOK_SCRIPT } from "./braino-hook-script.server";

export const CONNECT_BRANCH = "braino/connect";

/** The repository's own pull requests looked through: a fork's branch of the same name is someone else's. */
const OFFERS_READ = 5;

export type HookPullRequestResult =
  | {
      ok: true;
      /** The pull request opened or already open; null when the repository holds every file. */
      pullRequest: { number: number; url: string } | null;
      /** Files Braino left alone, each with why. */
      skipped: string[];
    }
  /** `empty`: no commit to build on. `unreadable`: GitHub would not show the repository. `refused`: a write was refused. */
  | { ok: false; reason: "empty" | "unreadable" | "refused" };

type Provider = Pick<PluginGithubProvider, "request">;

type Blob = {
  mode?: number;
  object?: { text?: string | null; isTruncated?: boolean } | null;
} | null;

interface Held {
  base: { branch: string; commit: string; tree: string } | null;
  /** Each path's file on the default branch: its git mode and text, null when binary or cut short. */
  files: Map<string, { mode: string; text: string | null } | null>;
  /** Whether the braino/connect branch is there already. */
  branch: boolean;
  open: { number: number; url: string } | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The files at `paths` on the default branch, the branch and its open pull request, in one query. */
async function held(
  provider: Provider,
  owner: string,
  name: string,
  paths: string[],
): Promise<Held | null> {
  const aliases = paths.map(
    (_, i) => `f${i}: file(path: $p${i}) { mode object { ... on Blob { text isTruncated } } }`,
  );
  const variables: Record<string, string> = {
    owner,
    name,
    branch: CONNECT_BRANCH,
    ref: `refs/heads/${CONNECT_BRANCH}`,
  };
  paths.forEach((path, i) => {
    variables[`p${i}`] = path;
  });
  const declared = paths.map((_, i) => `, $p${i}: String!`).join("");
  const output = await provider.request({
    method: "POST",
    path: "/graphql",
    body: {
      query: `query($owner: String!, $name: String!, $branch: String!, $ref: String!${declared}) {
        repository(owner: $owner, name: $name) {
          defaultBranchRef { name target { ... on Commit { oid tree { oid } ${aliases.join(" ")} } } }
          ref(qualifiedName: $ref) { name }
          pullRequests(headRefName: $branch, states: OPEN, first: ${OFFERS_READ}) { nodes { number url isCrossRepository } }
        }
      }`,
      variables,
    },
  });
  const repository = record(record(record(output.data)?.data)?.repository);
  if (!repository) return null;
  const head = record(repository.defaultBranchRef);
  const commit = record(head?.target);
  const tree = record(commit?.tree);
  const files: Held["files"] = new Map();
  paths.forEach((path, i) => {
    const file = (commit?.[`f${i}`] ?? null) as Blob;
    files.set(
      path,
      file
        ? {
            mode: (file.mode ?? 0).toString(8),
            text: file.object?.isTruncated ? null : (file.object?.text ?? null),
          }
        : null,
    );
  });
  const nodes = record(repository.pullRequests)?.nodes;
  const open = (Array.isArray(nodes) ? nodes : [])
    .map(record)
    .find((pr) => pr && pr.isCrossRepository === false);
  return {
    base:
      typeof head?.name === "string" &&
      typeof commit?.oid === "string" &&
      typeof tree?.oid === "string"
        ? { branch: head.name, commit: commit.oid, tree: tree.oid }
        : null,
    files,
    branch: Boolean(repository.ref),
    open:
      open && typeof open.number === "number" && typeof open.url === "string"
        ? { number: open.number, url: open.url }
        : null,
  };
}

async function post(
  provider: Provider,
  method: "POST" | "PATCH",
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const output = await provider.request({ method, path, body });
  const data = record(output.data);
  if (!data) throw new Error("GitHub's answer is not an object.");
  return data;
}

/**
 * Open (or keep) the pull request that adds Braino's hook and the workspace's
 * link to `repository`, which the caller has checked the workspace connected.
 * The branch is rebuilt on the default branch's last commit each time, so the
 * pull request never goes stale; a merged or closed one is followed by a new one.
 */
export async function offerHookPullRequest(input: {
  provider: Provider;
  /** owner/name. */
  repository: string;
  workspaceHandle: string;
  /** This instance's public origin. */
  host: string;
}): Promise<HookPullRequestResult> {
  const [owner = "", name = ""] = input.repository.split("/");
  const host = input.host.replace(/\/+$/, "");
  const url = `${host}/workspaces/${input.workspaceHandle}`;
  const mcp = `${host}${MCP_PATH}`;
  // Every path the files may be at: what an empty repository gets.
  const paths = projectFiles({ url, mcp, hookScript: HOOK_SCRIPT, read: () => null }).files.map(
    (file) => file.path,
  );
  let now: Held | null;
  try {
    now = await held(input.provider, owner, name, paths);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (!now) return { ok: false, reason: "unreadable" };
  const base = now.base;
  if (!base) return { ok: false, reason: "empty" };
  const { files, skipped } = projectFiles({
    url,
    mcp,
    hookScript: HOOK_SCRIPT,
    read: (path) => {
      const file = now.files.get(path);
      // A file GitHub wouldn't show as text isn't one Braino merges into.
      if (file && file.text === null) return "\u0000";
      return file?.text ?? null;
    },
  });
  const left = skipped.map((s) => s.reason);
  if (files.length === 0) return { ok: true, pullRequest: now.open, skipped: left };

  const title = `Connect this repository to Braino (${input.workspaceHandle})`;
  const git = `/repos/${owner}/${name}/git`;
  try {
    const tree = await post(input.provider, "POST", `${git}/trees`, {
      base_tree: base.tree,
      tree: files.map((file) => ({
        path: file.path,
        mode: now.files.get(file.path)?.mode ?? "100644",
        type: "blob",
        content: file.text,
      })),
    });
    const commit = await post(input.provider, "POST", `${git}/commits`, {
      message: title,
      tree: tree.sha,
      parents: [base.commit],
    });
    if (now.branch) {
      await post(input.provider, "PATCH", `${git}/refs/heads/${CONNECT_BRANCH}`, {
        sha: commit.sha,
        force: true,
      });
    } else {
      await post(input.provider, "POST", `${git}/refs`, {
        ref: `refs/heads/${CONNECT_BRANCH}`,
        sha: commit.sha,
      });
    }
    if (now.open) return { ok: true, pullRequest: now.open, skipped: left };
    const opened = await post(input.provider, "POST", `/repos/${owner}/${name}/pulls`, {
      title,
      head: CONNECT_BRANCH,
      base: base.branch,
      body: [
        `This connects the repository to the Braino workspace ${url}.`,
        "",
        "It saves the workspace and the Braino hook in `.braino/`, and names them in the settings of Claude Code, Codex, Cursor, VS Code (with GitHub Copilot) and Gemini CLI, keeping what those files said. Once it's merged, every agent that works here, a person's or a cloud task's, uses the workspace: each person signs in to Braino the first time their agent asks.",
      ].join("\n"),
    });
    if (typeof opened.number !== "number" || typeof opened.html_url !== "string") {
      return { ok: false, reason: "refused" };
    }
    return {
      ok: true,
      pullRequest: { number: opened.number, url: opened.html_url },
      skipped: left,
    };
  } catch {
    return { ok: false, reason: "refused" };
  }
}
