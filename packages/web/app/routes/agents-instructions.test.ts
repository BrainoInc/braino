// What the Braino hook reads from this instance at each moment, and where
// agents that probe for setup docs land. Before these routes the hook fell
// back to one generic line (OPEN_BRAINO_INSTRUCTIONS in the braino package's
// hook.mjs) for a session's start, and to nothing before a prompt.
import { describe, expect, it } from "vitest";
import { BRAINO_REMINDER, BRAINO_STOP } from "~/lib/agent-instructions";
import { HOOK_SCRIPT_FINGERPRINT } from "~/lib/braino-hook-script.server";
import { loader as probe } from "~/routes/agent-probes";
import { loader as agentsPage } from "~/routes/agents";
import { loader as instructions } from "~/routes/agents.instructions[.]md";
import routes from "../routes";

const HOST = "https://knowledge.example";

async function at(query: string): Promise<string> {
  const response = instructions({
    request: new Request(`${HOST}/agents/instructions.md?${query}`),
  });
  expect(response.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
  return response.text();
}

describe("/agents/instructions.md", () => {
  it("opens a new thread on the question, recommending the project's workspace", async () => {
    const text = await at(`at=new-thread&workspace=acme&script=${HOOK_SCRIPT_FINGERPRINT}`);
    expect(text).toContain("ask the user whether to use Braino for it");
    expect(text).toContain("recommending acme");
    expect(text).toContain(`Braino (${HOST})`);
    expect(text).not.toContain("save it again");
  });

  it("asks the agent of an older copy of the hook to save it again", async () => {
    const text = await at("at=session&script=0123456789ab");
    expect(text).toContain(`curl -fsSL ${HOST}/agents/braino-hook.mjs -o .braino/hook.mjs`);
  });

  it("gives the reminder before a prompt and the record line at a turn's end", async () => {
    expect(await at("at=prompt")).toBe(BRAINO_REMINDER);
    expect(await at("at=stop")).toBe(BRAINO_STOP);
  });

  it("ignores a workspace that is not a handle", async () => {
    const text = await at("at=agents-md&workspace=%3Cscript%3E");
    expect(text).not.toContain("<script>");
  });
});

describe("/agents and the probes", () => {
  it("shows the instructions with this instance's address", () => {
    const data = agentsPage({ request: new Request(`${HOST}/agents`) });
    expect(data.instructions).toContain(`${HOST}/mcp`);
    expect(data.commitGate).toContain(`${HOST}/agents/braino-hook.mjs`);
  });

  it("sends a probing agent to /agents", async () => {
    const paths = routes.filter((r) => r.file === "routes/agent-probes.ts").map((r) => r.path);
    expect(paths).toEqual(expect.arrayContaining(["docs", "setup", "api/docs"]));
    const response = await probe();
    expect(response.headers.get("Location")).toBe("/agents");
  });
});
