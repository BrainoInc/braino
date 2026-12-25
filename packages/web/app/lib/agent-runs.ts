export const RUNS = ["local", "cloud", "personal"] as const;
export type Run = (typeof RUNS)[number];
