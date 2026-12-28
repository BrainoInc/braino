// Types for the Braino hook script, which stays plain JavaScript so a project
// runs it with node alone. The test imports its pure parts.
export const INSTRUCTIONS_PATH: string;
export function allowSlowConnections(): void;

export interface HookConfig {
  root: string;
  origin: string;
  workspace: string | null;
  token: string | null;
  timeoutMs: number;
  budget: number;
  /** Which agent runs the hook (`agentOf`), set for an event's requests. */
  agent?: string;
}

export function readProjectWorkspace(
  cwd: string,
  home?: string,
): { root: string; origin: string | null; workspace: string | null } | null;
export function readHookToken(cwd: string, workspace: string | null, home?: string): string | null;
export function readOwnHookToken(workspace: string | null, home?: string): string | null;
export function resolveConfig(env: Record<string, string | undefined>, cwd: string): HookConfig;
export interface HookEvent {
  kind: "session" | "prompt" | "file" | "stop" | "prompt-seen" | "tool";
  cwd: string | null;
  session?: string | null;
  turn?: string | null;
  resumed?: boolean;
  prompt?: string;
  path?: string | null;
  again?: boolean;
}
export interface HookRequest {
  url: string;
  cacheKey: string | null;
  marksSeen: boolean;
}
export function readEvent(
  raw: unknown,
  client?: string | null,
  named?: string | null,
): HookEvent | null;
export function agentOf(
  client: string | null,
  env: Record<string, string | undefined>,
): "claude-code" | "codex" | "cursor" | "copilot" | "gemini";
export function fingerprint(script: string): string;
export function leadUrl(at: string, config: HookConfig): string;
export function planFor(
  event: HookEvent,
  config: HookConfig,
): { leads: string[]; requests: HookRequest[] } | null;
export function render(
  client: string | null,
  raw: Record<string, unknown>,
  event: HookEvent,
  context: string,
): string | null;
export function once(kind: string, key: string | null, ttlMs: number): boolean;
export function main(
  stdinText: string,
  env?: Record<string, string | undefined>,
  cwd?: string,
  client?: string | null,
  named?: string | null,
): Promise<string | null>;
export function installGitHook(cwd: string, name: string, script?: string): string | null;
export function stampCommit(
  messageFile: string | undefined,
  env?: Record<string, string | undefined>,
  cwd?: string,
): boolean;
export function gateCommit(
  messageFile: string | undefined,
  env?: Record<string, string | undefined>,
  cwd?: string,
): Promise<{ pass: boolean; say: string | null }>;
