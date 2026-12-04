// Types for ./agents.mjs, which stays plain JavaScript so the command runs with node alone.
export interface AgentFile {
  /** Relative to the project (or the home folder), or absolute where the system names it. */
  path: string;
  text: string;
}
export const PROJECT_HOOK: string;
export function projectFiles(opts: {
  url: string;
  mcp: string;
  hookScript: string;
  read: (path: string) => string | null;
}): { files: AgentFile[]; skipped: SkippedFile[] };
/** A file Braino left alone, and what to add to it by hand. */
export interface SkippedFile {
  agent: string;
  path: string;
  reason: string;
  add: string;
}
