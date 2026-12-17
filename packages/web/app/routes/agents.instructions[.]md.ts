// GET /agents/instructions.md: the instructions for agents as plain text,
// and everything else the Braino hook (the braino package's hook.mjs) tells the agent,
// by moment (?at=new-thread&workspace=…, ?at=session, ?at=prompt, ?at=stop), so no
// project keeps a copy of any of it (agentInstructionsAt), and the Braino
// section its setup line leaves in a cloud environment's AGENTS.md
// (?at=agents-md&workspace=…). A session's start names the copy of the hook it
// runs from (&script=…), and any but the one Braino serves is asked to save
// it again. Public, like /agents: the workspace counts only as a handle.
import { isHandle } from "@braino/shared";
import { agentInstructionsAt } from "~/lib/agent-instructions";
import { HOOK_SCRIPT_FINGERPRINT } from "~/lib/braino-hook-script.server";
import { publicOrigin } from "~/lib/public-origin.server";

export function loader({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const workspace = params.get("workspace");
  const text = agentInstructionsAt(
    publicOrigin(request),
    params.get("at"),
    isHandle(workspace) ? workspace : null,
    params.get("script") !== HOOK_SCRIPT_FINGERPRINT,
  );
  return new Response(text, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=600",
    },
  });
}
