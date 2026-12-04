import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import { authenticateMcpToken } from "../mcp-core.js";
import {
  McpOauthError,
  decideMcpDeviceAuthorization,
  getMcpDeviceAuthorization,
  pollMcpDeviceAuthorization,
  registerMcpOauthClient,
  revokeMcpOauthToken,
  startMcpDeviceAuthorization,
} from "../mcp-oauth.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;
const resource = "https://knowledge.example/mcp";

async function fixture() {
  const setup = await initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  // As `braino connect` registers: no redirect, the device grant.
  const cli = await registerMcpOauthClient(client(), {
    clientName: "Braino CLI",
    redirectUris: ["urn:ietf:wg:oauth:2.0:oob"],
  });
  return { setup, cli };
}

async function errorOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (caught) {
    if (caught instanceof McpOauthError) return caught.code;
    throw caught;
  }
  return "no error";
}

/** Let the next poll through, as waiting out the interval would. */
async function waitOutInterval() {
  await db.query(
    "UPDATE oauth_device_authorizations SET last_polled_at = now() - interval '1 minute'",
  );
}

describe("the device authorization grant (RFC 8628)", () => {
  it("signs a command in once its person allows it in the browser", async () => {
    const { setup, cli } = await fixture();
    const started = await startMcpDeviceAuthorization(client(), { clientId: cli.clientId });
    expect(started).toMatchObject({
      deviceCode: expect.stringMatching(/^braino_dc_/),
      userCode: expect.stringMatching(/^[A-Z]{4}-[A-Z]{4}$/),
      expiresIn: 900,
      interval: 5,
    });

    // Polling before the person decides waits, and polling too fast slows down.
    const poll = () =>
      pollMcpDeviceAuthorization(client(), {
        deviceCode: started.deviceCode,
        clientId: cli.clientId,
        resource,
      });
    expect(await errorOf(poll())).toBe("authorization_pending");
    expect(await errorOf(poll())).toBe("slow_down");

    expect(await getMcpDeviceAuthorization(client(), started.userCode.toLowerCase())).toEqual({
      clientName: "Braino CLI",
      status: "pending",
    });
    await decideMcpDeviceAuthorization(client(), {
      userCode: started.userCode,
      userId: setup.owner.id,
      workspaceId: setup.workspace.id,
      allow: true,
    });
    expect(await getMcpDeviceAuthorization(client(), started.userCode)).toMatchObject({
      status: "approved",
    });

    await waitOutInterval();
    const tokens = await poll();
    expect(tokens).toMatchObject({
      access_token: expect.stringMatching(/^braino_at_/),
      refresh_token: expect.stringMatching(/^braino_rt_/),
    });
    expect(await authenticateMcpToken(client(), tokens.access_token, resource)).toMatchObject({
      userId: setup.owner.id,
      workspaceId: setup.workspace.id,
      role: "owner",
      label: "Braino CLI",
    });
    // The code signs in once.
    await waitOutInterval();
    expect(await errorOf(poll())).toBe("invalid_grant");
  });

  it("tells the command when its person said no, or took too long", async () => {
    const { setup, cli } = await fixture();
    const denied = await startMcpDeviceAuthorization(client(), { clientId: cli.clientId });
    await decideMcpDeviceAuthorization(client(), {
      userCode: denied.userCode,
      userId: setup.owner.id,
      workspaceId: setup.workspace.id,
      allow: false,
    });
    expect(
      await errorOf(
        pollMcpDeviceAuthorization(client(), {
          deviceCode: denied.deviceCode,
          clientId: cli.clientId,
          resource,
        }),
      ),
    ).toBe("access_denied");

    const late = await startMcpDeviceAuthorization(client(), { clientId: cli.clientId });
    await db.query(
      "UPDATE oauth_device_authorizations SET expires_at = now() - interval '1 second' WHERE user_code = $1",
      [late.userCode],
    );
    expect(await getMcpDeviceAuthorization(client(), late.userCode)).toMatchObject({
      status: "expired",
    });
    expect(
      await errorOf(
        pollMcpDeviceAuthorization(client(), {
          deviceCode: late.deviceCode,
          clientId: cli.clientId,
          resource,
        }),
      ),
    ).toBe("expired_token");
    await expect(
      decideMcpDeviceAuthorization(client(), {
        userCode: late.userCode,
        userId: setup.owner.id,
        workspaceId: setup.workspace.id,
        allow: true,
      }),
    ).rejects.toThrow(McpOauthError);
  });

  it("refuses an unknown client, another client's code and a non-member", async () => {
    const { setup, cli } = await fixture();
    expect(
      await errorOf(startMcpDeviceAuthorization(client(), { clientId: "braino_client_nobody" })),
    ).toBe("invalid_client");
    const started = await startMcpDeviceAuthorization(client(), { clientId: cli.clientId });
    const other = await registerMcpOauthClient(client(), {
      clientName: "Other",
      redirectUris: ["urn:ietf:wg:oauth:2.0:oob"],
    });
    expect(
      await errorOf(
        pollMcpDeviceAuthorization(client(), {
          deviceCode: started.deviceCode,
          clientId: other.clientId,
          resource,
        }),
      ),
    ).toBe("invalid_grant");
    await db.query(
      "INSERT INTO users (id, username, data) VALUES ('user_stranger', 'stranger', '{}')",
    );
    expect(
      await errorOf(
        decideMcpDeviceAuthorization(client(), {
          userCode: started.userCode,
          userId: "user_stranger",
          workspaceId: setup.workspace.id,
          allow: true,
        }),
      ),
    ).toBe("access_denied");
    expect(await getMcpDeviceAuthorization(client(), "NOPE-NOPE")).toBeNull();
  });
});

describe("token revocation (RFC 7009)", () => {
  it("revokes a sign-in's access and refresh tokens, and ignores what it doesn't know", async () => {
    const { setup, cli } = await fixture();
    const started = await startMcpDeviceAuthorization(client(), { clientId: cli.clientId });
    await decideMcpDeviceAuthorization(client(), {
      userCode: started.userCode,
      userId: setup.owner.id,
      workspaceId: setup.workspace.id,
      allow: true,
    });
    const tokens = await pollMcpDeviceAuthorization(client(), {
      deviceCode: started.deviceCode,
      clientId: cli.clientId,
      resource,
    });
    await revokeMcpOauthToken(client(), tokens.refresh_token);
    await revokeMcpOauthToken(client(), tokens.access_token);
    await revokeMcpOauthToken(client(), "braino_at_unknown");
    expect(await authenticateMcpToken(client(), tokens.access_token, resource)).toBeNull();
    const refresh = await db.query<{ revoked: boolean }>(
      "SELECT revoked FROM oauth_refresh_tokens WHERE client_id = $1",
      [cli.clientId],
    );
    expect(refresh.rows).toEqual([{ revoked: true }]);
  });
});
