import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PoolClient } from "@braino/db";
import type { PluginManifest } from "@braino/plugin-runtime";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { listBundledPlugins, refreshBundledPluginInstallations } from "../bundled-plugins.js";
import { installPlugin } from "../plugin-installations.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

let db: PGlite;
let bundle: string;

beforeEach(async () => {
  db = await freshDb();
  bundle = await mkdtemp(join(tmpdir(), "braino-bundle-"));
});

afterEach(async () => {
  await rm(bundle, { recursive: true, force: true });
});

const client = () => db as unknown as PoolClient;
const encryptionKey = "plugin-secret-test-key-with-more-than-thirty-two-characters";
const component = (build: string) => new TextEncoder().encode(`component:${build}`);
const digest = (artifact: Uint8Array) =>
  `sha256:${createHash("sha256").update(artifact).digest("hex")}`;
const slack = (version: string, network = ["*.braino.dev"]): PluginManifest => ({
  protocolVersion: 2,
  id: "braino.slack",
  name: "Señor Braino for Slack",
  version,
  capabilities: { "team_chat.send": 1 },
  permissions: { network },
  configurationSchema: {
    type: "object",
    properties: { installation_id: { type: "string" } },
  },
  secretSchema: { type: "object", properties: { gateway_secret: { type: "string" } } },
});
const postmark: PluginManifest = {
  protocolVersion: 2,
  id: "acme.postmark",
  name: "Postmark",
  version: "1.0.0",
  capabilities: { "email.send": 1 },
  permissions: { network: ["api.postmarkapp.com"] },
};

async function ship(stem: string, manifest: PluginManifest, artifact: Uint8Array) {
  await writeFile(join(bundle, `${stem}.manifest.json`), JSON.stringify(manifest));
  await writeFile(join(bundle, `${stem}.wasm`), artifact);
}

async function workspaces() {
  const first = await initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  await db.query(
    `INSERT INTO workspaces (id, handle, name, constitution)
     VALUES ('workspace_second', 'second', 'Second', '')`,
  );
  await db.query(
    `INSERT INTO users (id, username, name, email, password_hash, data)
     VALUES ('user_second_owner', 'second-owner', 'Second Owner', 'second@example.com', 'hash', '{}')`,
  );
  await db.query(
    `INSERT INTO workspace_users (workspace_id, user_id, role)
     VALUES ('workspace_second', 'user_second_owner', 'owner')`,
  );
  return [
    { workspaceId: first.workspace.id, userId: first.owner.id },
    { workspaceId: "workspace_second", userId: "user_second_owner" },
  ] as const;
}

describe("bundled plugins", () => {
  it("lists each manifest in the bundle with its component", async () => {
    await ship("braino_slack", slack("0.3.0"), component("new"));

    const listed = await listBundledPlugins(bundle);

    expect(listed.map((plugin) => plugin.manifest)).toEqual([slack("0.3.0")]);
    await expect(listed[0]?.readComponent()).resolves.toEqual(Buffer.from(component("new")));
    await expect(listBundledPlugins(join(bundle, "missing"))).resolves.toEqual([]);
  });

  it("moves every installation of a bundled plugin to the build this image ships", async () => {
    const owners = await workspaces();
    const installed = [];
    for (const owner of owners) {
      installed.push(
        await installPlugin(client(), {
          ...owner,
          manifest: slack("0.2.1"),
          component: component("old"),
          configuration: { installation_id: `gateway_${owner.workspaceId}` },
          secrets: { gateway_secret: "secret" },
          encryptionKey,
        }),
      );
    }
    await installPlugin(client(), {
      ...owners[0],
      manifest: postmark,
      component: component("postmark"),
    });
    await db.query("UPDATE plugin_installations SET verified_at = now(), enabled = false");
    await ship("braino_slack", slack("0.3.0", ["*.braino.dev", "slack.com"]), component("new"));
    await ship("acme_unused", { ...postmark, id: "acme.unused" }, component("unused"));

    await expect(refreshBundledPluginInstallations(client(), bundle)).resolves.toBe(2);

    const rows = await db.query<{
      id: string;
      version: string;
      artifact_digest: string;
      configuration: unknown;
      enabled: boolean;
      verified: boolean;
      secrets: number;
    }>(
      `SELECT i.id, i.manifest->>'version' AS version, i.artifact_digest, i.configuration,
              i.enabled, i.verified_at IS NOT NULL AS verified,
              (SELECT count(*)::int FROM plugin_installation_secrets s
                WHERE s.installation_id = i.id) AS secrets
         FROM plugin_installations i
        WHERE i.manifest->>'id' = 'braino.slack'
        ORDER BY i.workspace_id`,
    );
    expect(rows.rows).toEqual(
      installed
        .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
        .map((installation) => ({
          id: installation.id,
          version: "0.3.0",
          artifact_digest: digest(component("new")),
          configuration: { installation_id: `gateway_${installation.workspaceId}` },
          enabled: false,
          verified: true,
          secrets: 1,
        })),
    );
    const untouched = await db.query<{ artifact_digest: string }>(
      "SELECT artifact_digest FROM plugin_installations WHERE manifest->>'id' = 'acme.postmark'",
    );
    expect(untouched.rows).toEqual([{ artifact_digest: digest(component("postmark")) }]);
    const unused = await db.query("SELECT 1 FROM plugin_artifacts WHERE digest = $1", [
      digest(component("unused")),
    ]);
    expect(unused.rows).toEqual([]);

    await expect(refreshBundledPluginInstallations(client(), bundle)).resolves.toBe(0);
  });
});
