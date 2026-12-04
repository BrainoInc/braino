import type { PoolClient } from "@braino/db";
import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { freshDb } from "../../../db/src/__tests__/fresh-db.js";
import {
  hookAgent,
  hookAgentForClient,
  recordHookBriefing,
  unbriefedHookNote,
} from "../hook-briefings.js";
import { initializeSingleWorkspace } from "../single-workspace.js";

let db: PGlite;

beforeEach(async () => {
  db = await freshDb();
});

const client = () => db as unknown as PoolClient;
const origin = "https://meta.braino.dev";

async function owner() {
  const setup = await initializeSingleWorkspace(client(), {
    workspaceHandle: "acme",
    workspaceName: "Acme",
    ownerEmail: "owner@example.com",
    ownerUsername: "owner",
    ownerName: "Acme Owner",
    ownerPasswordHash: "scrypt$salt$key",
  });
  return setup.owner.id;
}

describe("hook briefings", () => {
  it("names the agents that run the hook, by their header or their OAuth client", () => {
    expect(hookAgent("codex")).toBe("codex");
    expect(hookAgent(" claude-code ")).toBe("claude-code");
    expect(hookAgent("chatgpt")).toBeNull();
    expect(hookAgent(null)).toBeNull();
    expect(hookAgentForClient("Claude Code (braino)")).toBe("claude-code");
    expect(hookAgentForClient("Codex")).toBe("codex");
    expect(hookAgentForClient("Cursor")).toBe("cursor");
    expect(hookAgentForClient("Visual Studio Code")).toBe("copilot");
    expect(hookAgentForClient("Gemini CLI MCP Client")).toBe("gemini");
    expect(hookAgentForClient("ChatGPT")).toBeNull();
    expect(hookAgentForClient("Braino CLI")).toBeNull();
  });

  it("asks an agent the hook hasn't briefed in a day to tell its person, and no one else", async () => {
    const userId = await owner();
    const now = new Date();
    const note = await unbriefedHookNote(client(), { userId, clientName: "Codex", origin, now });
    expect(note).toContain("Braino's hook hasn't briefed Codex for you in the last day");
    expect(note).toContain(`${origin}/agents/connect?run=local`);
    // A chat app runs no hook.
    expect(
      await unbriefedHookNote(client(), { userId, clientName: "ChatGPT", origin, now }),
    ).toBeNull();

    await recordHookBriefing(client(), { userId, agent: "codex" });
    await recordHookBriefing(client(), { userId, agent: "codex" });
    expect(
      await unbriefedHookNote(client(), { userId, clientName: "Codex", origin, now }),
    ).toBeNull();
    // Another agent of the same person still gets the note.
    expect(
      await unbriefedHookNote(client(), {
        userId,
        clientName: "Claude Code (braino)",
        origin,
        now,
      }),
    ).toContain("Claude Code");
    // A day later the briefing is old.
    const tomorrow = new Date(now.getTime() + 25 * 60 * 60_000);
    expect(
      await unbriefedHookNote(client(), { userId, clientName: "Codex", origin, now: tomorrow }),
    ).toContain("Codex");
  });
});
