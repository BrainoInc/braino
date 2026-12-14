import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import {
  connectGithubRepositoryWithPlugin,
  listGithubConnections,
  syncGithubConnection,
} from "../github-connections.js";
import type { PluginGithubProvider } from "../plugin-github.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

// One workspace brings several repositories (Mutay, 2026-12-14: Meta Braino has
// to judge hosted-braino and plugin-gateway as well as braino). Each repository
// is its own connection, with its own auditor, and they all fill the
// workspace's one GitHub issues, pull requests and codebase collections.

let db: PGlite;
beforeEach(async () => {
  db = await freshDb();
});

const scope = async <T>(operation: (client: PoolClient) => Promise<T>): Promise<T> =>
  operation(db as unknown as PoolClient);

const REPOSITORIES = ["acme/widgets", "acme/gears"];

async function fixture() {
  return initializeSingleWorkspace(db as unknown as PoolClient, {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
}

/** The GitHub App, installed on the whole acme account: each repository has
 *  one file, one issue and one pull request of its own. */
async function appOnAcme(workspaceId: string, ownerId: string): Promise<PluginGithubProvider> {
  const digest = `sha256:${"0".repeat(64)}`;
  await db.query(
    "INSERT INTO plugin_artifacts (digest, component) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [digest, new Uint8Array([0])],
  );
  await db.query(
    `INSERT INTO plugin_installations
       (id, workspace_id, manifest, artifact_digest, configuration,
        created_by_user_id, updated_by_user_id)
     VALUES ('plugin_installation_github', $1, $2::jsonb, $3, '{}'::jsonb, $4, $4)`,
    [workspaceId, JSON.stringify({ id: "braino.github" }), digest, ownerId],
  );
  return {
    installation: {
      workspaceId,
      installationId: "plugin_installation_github",
      pluginId: "braino.github",
    },
    repositories: async () => REPOSITORIES.map((fullName) => ({ fullName, defaultBranch: "main" })),
    request: async ({ path }: { path: string }) => {
      const repository = REPOSITORIES.find((name) => path.startsWith(`/repos/${name}`));
      if (!repository) throw new Error(`Unexpected GitHub plugin path: ${path}`);
      const name = repository.split("/")[1];
      const rest = path.slice(`/repos/${repository}`.length);
      if (rest === "") {
        return { data: { full_name: repository, default_branch: "main" }, next: null };
      }
      if (rest === "/git/trees/main?recursive=1") {
        return {
          data: {
            truncated: false,
            tree: [{ path: `${name}.py`, type: "blob", sha: `${name}-sha`, size: 8 }],
          },
          next: null,
        };
      }
      if (rest === `/git/blobs/${name}-sha`) {
        return {
          data: { encoding: "base64", content: Buffer.from(`# ${name}\n`).toString("base64") },
          next: null,
        };
      }
      if (rest.startsWith("/issues?")) {
        return {
          data: [
            {
              number: 1,
              title: `First ${name} issue`,
              body: "",
              html_url: `https://github.com/${repository}/issues/1`,
              state: "open",
              created_at: "2026-12-01T10:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
              user: { login: "octo" },
              labels: [],
            },
          ],
          next: null,
        };
      }
      if (rest.startsWith("/pulls?")) {
        return {
          data: [
            {
              number: 2,
              title: `First ${name} pull request`,
              body: "",
              html_url: `https://github.com/${repository}/pull/2`,
              state: "open",
              draft: false,
              merged_at: null,
              created_at: "2026-12-01T11:00:00Z",
              updated_at: "2026-12-01T11:00:00Z",
              user: { login: "octo" },
              labels: [],
              head: { ref: "topic" },
              base: { ref: "main" },
            },
          ],
          next: null,
        };
      }
      throw new Error(`Unexpected GitHub plugin path: ${path}`);
    },
  } as unknown as PluginGithubProvider;
}

describe("a workspace with several GitHub repositories", () => {
  it("connects each repository into the workspace's same three collections", async () => {
    const setup = await fixture();
    const plugin = await appOnAcme(setup.workspace.id, setup.owner.id);
    const connect = (repository: string) =>
      connectGithubRepositoryWithPlugin(scope, {
        workspaceId: setup.workspace.id,
        userId: setup.owner.id,
        repository,
        plugin,
      });

    const widgets = await connect("acme/widgets");
    const gears = await connect("acme/gears");

    expect(gears.id).not.toBe(widgets.id);
    expect(gears.repository).toBe("acme/gears");
    expect({
      issues: gears.issuesCollectionHandle,
      pulls: gears.pullRequestsCollectionHandle,
      code: gears.codeCollectionHandle,
    }).toEqual({
      issues: widgets.issuesCollectionHandle,
      pulls: widgets.pullRequestsCollectionHandle,
      code: widgets.codeCollectionHandle,
    });
    const listed = await scope((client) =>
      listGithubConnections(client, setup.workspace.id, setup.owner.id),
    );
    expect(listed.map((connection) => connection.repository)).toEqual([
      "acme/widgets",
      "acme/gears",
    ]);
  });

  it("connects a repository again as the same connection", async () => {
    const setup = await fixture();
    const plugin = await appOnAcme(setup.workspace.id, setup.owner.id);
    const input = {
      workspaceId: setup.workspace.id,
      userId: setup.owner.id,
      repository: "acme/widgets",
      plugin,
    };
    const first = await connectGithubRepositoryWithPlugin(scope, input);
    await connectGithubRepositoryWithPlugin(scope, {
      ...input,
      repository: "acme/gears",
    });
    const again = await connectGithubRepositoryWithPlugin(scope, input);

    expect(again.id).toBe(first.id);
    expect(
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM github_connections")).rows[0]
        ?.n,
    ).toBe(2);
  });

  it("syncs each repository's files, issues and pull requests without dropping the other's", async () => {
    const setup = await fixture();
    const plugin = await appOnAcme(setup.workspace.id, setup.owner.id);
    for (const repository of REPOSITORIES) {
      const connection = await connectGithubRepositoryWithPlugin(scope, {
        workspaceId: setup.workspace.id,
        userId: setup.owner.id,
        repository,
        plugin,
      });
      await syncGithubConnection(scope, {
        connectionId: connection.id,
        plugin,
        userId: setup.owner.id,
        codeGraphClient: null,
      });
    }

    const files = await db.query<{ repo: string; path: string }>(
      "SELECT repo, path FROM code_files ORDER BY repo",
    );
    expect(files.rows).toEqual([
      { repo: "acme/gears", path: "gears.py" },
      { repo: "acme/widgets", path: "widgets.py" },
    ]);
    const locators = await db.query<{ locator: string }>(
      "SELECT locator FROM nodes WHERE locator LIKE 'https://github.com/%' ORDER BY locator",
    );
    expect(locators.rows.map((row) => row.locator)).toEqual([
      "https://github.com/acme/gears/issues/1",
      "https://github.com/acme/gears/pull/2",
      "https://github.com/acme/widgets/issues/1",
      "https://github.com/acme/widgets/pull/2",
    ]);
  });
});
