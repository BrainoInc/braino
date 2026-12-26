import { describe, expect, it, vi } from "vitest";

vi.mock("../braino-hook-script.server", () => ({ HOOK_SCRIPT: "// hook\n" }));

import { projectFiles } from "braino/agents";
import { CONNECT_BRANCH, offerHookPullRequest } from "../connect-repository.server";

// Okiemute, 2026-12-25: connecting a repository adds Braino's hook to it by a
// pull request Braino's GitHub App opens. Every call goes through the
// workspace's GitHub plugin, which this fake stands in for.

const HOST = "https://acme.braino.test";
const URL_ = `${HOST}/workspaces/acme`;
const MCP = `${HOST}/mcp`;
const every = projectFiles({ url: URL_, mcp: MCP, hookScript: "// hook\n", read: () => null });

type Call = { method: string; path: string; body?: Record<string, unknown> };

function github(
  at: {
    files?: Record<string, string | null>;
    base?: boolean;
    branch?: boolean;
    open?: { number: number; url: string; isCrossRepository: boolean }[];
    refuse?: string;
    repository?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const request = vi.fn(async (input: Call) => {
    calls.push(input);
    if (at.refuse && input.path.endsWith(at.refuse)) throw new Error("Plugin execution failed.");
    if (input.path === "/graphql") {
      if (at.repository === false) return { data: { data: { repository: null } }, next: null };
      const variables = (input.body?.variables ?? {}) as Record<string, string>;
      const target: Record<string, unknown> = { oid: "commit0", tree: { oid: "tree0" } };
      for (const [key, path] of Object.entries(variables)) {
        if (!/^p\d+$/.test(key)) continue;
        const text = at.files?.[path];
        target[`f${key.slice(1)}`] =
          text === undefined ? null : { mode: 0o100755, object: { text, isTruncated: false } };
      }
      return {
        data: {
          data: {
            repository: {
              defaultBranchRef: at.base === false ? null : { name: "main", target },
              ref: at.branch ? { name: CONNECT_BRANCH } : null,
              pullRequests: { nodes: at.open ?? [] },
            },
          },
        },
        next: null,
      };
    }
    if (input.path.endsWith("/git/trees")) return { data: { sha: "tree1" }, next: null };
    if (input.path.endsWith("/git/commits")) return { data: { sha: "commit1" }, next: null };
    if (input.path.endsWith("/pulls")) {
      return {
        data: { number: 7, html_url: "https://github.com/acme/site/pull/7" },
        next: null,
      };
    }
    return { data: {}, next: null };
  });
  return { provider: { request }, calls };
}

const offer = (provider: ReturnType<typeof github>["provider"]) =>
  offerHookPullRequest({
    // biome-ignore lint/suspicious/noExplicitAny: the fake has the one method used
    provider: provider as any,
    repository: "acme/site",
    workspaceHandle: "acme",
    host: `${HOST}/`,
  });

describe("the pull request that adds Braino's hook to a connected repository", () => {
  it("commits every file on a new branch off the default branch and opens the pull request", async () => {
    const { provider, calls } = github();
    expect(await offer(provider)).toEqual({
      ok: true,
      pullRequest: { number: 7, url: "https://github.com/acme/site/pull/7" },
      skipped: [],
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /graphql",
      "POST /repos/acme/site/git/trees",
      "POST /repos/acme/site/git/commits",
      "POST /repos/acme/site/git/refs",
      "POST /repos/acme/site/pulls",
    ]);
    // Only a read reaches GraphQL: the gateway lets through nothing else there.
    expect(String(calls[0]?.body?.query).trimStart().startsWith("query")).toBe(true);
    const tree = calls[1]?.body as { base_tree: string; tree: { path: string; content: string }[] };
    expect(tree.base_tree).toBe("tree0");
    expect(tree.tree.map((f) => f.path).sort()).toEqual(every.files.map((f) => f.path).sort());
    expect(tree.tree.find((f) => f.path === ".braino/workspace")?.content).toBe(`${URL_}\n`);
    expect(tree.tree.find((f) => f.path === ".braino/hook.mjs")?.content).toBe("// hook\n");
    expect(calls[2]?.body).toMatchObject({ tree: "tree1", parents: ["commit0"] });
    expect(calls[3]?.body).toEqual({ ref: `refs/heads/${CONNECT_BRANCH}`, sha: "commit1" });
    expect(calls[4]?.body).toMatchObject({
      head: CONNECT_BRANCH,
      base: "main",
      title: "Connect this repository to Braino (acme)",
    });
  });

  it("moves a branch that is there already and keeps its open pull request", async () => {
    const open = {
      number: 3,
      url: "https://github.com/acme/site/pull/3",
      isCrossRepository: false,
    };
    const { provider, calls } = github({ branch: true, open: [open] });
    expect(await offer(provider)).toEqual({
      ok: true,
      pullRequest: { number: 3, url: open.url },
      skipped: [],
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /graphql",
      "POST /repos/acme/site/git/trees",
      "POST /repos/acme/site/git/commits",
      `PATCH /repos/acme/site/git/refs/heads/${CONNECT_BRANCH}`,
    ]);
    expect(calls[3]?.body).toEqual({ sha: "commit1", force: true });
  });

  it("takes a fork's pull request from a branch of the same name for someone else's", async () => {
    const fork = { number: 9, url: "https://github.com/acme/site/pull/9", isCrossRepository: true };
    const { provider } = github({ open: [fork] });
    expect(await offer(provider)).toMatchObject({ ok: true, pullRequest: { number: 7 } });
  });

  it("writes nothing when the repository holds every file", async () => {
    const files = Object.fromEntries(every.files.map((f) => [f.path, f.text]));
    const { provider, calls } = github({ files });
    expect(await offer(provider)).toEqual({ ok: true, pullRequest: null, skipped: [] });
    expect(calls).toHaveLength(1);
  });

  it("keeps a file's mode and offers only the files that differ", async () => {
    const hook = every.files.find((f) => f.path === ".braino/hook.mjs");
    const { provider, calls } = github({
      files: { ".braino/hook.mjs": hook?.text ?? "", ".braino/workspace": "https://old\n" },
    });
    await offer(provider);
    const tree = calls[1]?.body as { tree: { path: string; mode: string }[] };
    expect(tree.tree.map((f) => f.path)).not.toContain(".braino/hook.mjs");
    expect(tree.tree.find((f) => f.path === ".braino/workspace")?.mode).toBe("100755");
  });

  it("says an empty repository has nothing to build on", async () => {
    const { provider, calls } = github({ base: false });
    expect(await offer(provider)).toEqual({ ok: false, reason: "empty" });
    expect(calls).toHaveLength(1);
  });

  it("says GitHub didn't show the repository when the read fails or finds none", async () => {
    expect(await offer(github({ refuse: "/graphql" }).provider)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(await offer(github({ repository: false }).provider)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  it("reports a refused write, as an App that only reads gives", async () => {
    for (const refuse of ["/git/trees", "/git/commits", "/git/refs", "/pulls"]) {
      expect(await offer(github({ refuse }).provider), refuse).toEqual({
        ok: false,
        reason: "refused",
      });
    }
  });
});
