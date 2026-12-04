// Types for ./connect.mjs, which stays plain JavaScript so the command runs with node alone.
export function parseArgs(argv: string[]): {
  command: string | undefined;
  workspace: string | null;
  host: string;
  browser: boolean;
};
export function main(argv: string[], deps?: Partial<ConnectOptions>): Promise<number>;
export interface ConnectOptions {
  workspace: string;
  host: string;
  cwd?: string;
  home?: string;
  env?: Record<string, string | undefined>;
  platform?: string;
  fetchImpl?: typeof fetch;
  say?: (line: string) => void;
  open?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  run?: (command: string, args: string[]) => boolean;
}
export function connect(options: ConnectOptions): Promise<{
  scope: "user" | "project";
  root: string;
  agents: { id: string; written?: string[] }[];
}>;
