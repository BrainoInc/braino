// The Braino hook's script (the braino package's hook.mjs, from Braino Open) as
// Braino serves it, and
// how Braino tells a project's copy of it from that one: by its fingerprint,
// the start of its SHA-256, which the script computes of its own file and
// names at a session's start. Any other copy is an older one, so its agent is
// asked to save it again (agentInstructionsAt in lib/agent-instructions.ts):
// a change to the script reaches every project without anyone keeping a
// version of it (Alexander, 2026-11-12, "Make agents aware of outdated
// instructions"). Server only: the script's source stays out of the pages.

import { createHash } from "node:crypto";
import source from "braino/hook.mjs?raw";

/** The script, whole, as /agents/braino-hook.mjs serves it. */
export const HOOK_SCRIPT = source;

/**
 * A copy of the script as the script names its own (`fingerprint` there): the
 * start of its SHA-256, whatever line endings a checkout gave it.
 */
export function scriptFingerprint(script: string): string {
  return createHash("sha256").update(script.replace(/\r/g, "")).digest("hex").slice(0, 12);
}

/** The fingerprint of the copy Braino serves. */
export const HOOK_SCRIPT_FINGERPRINT = scriptFingerprint(source);
