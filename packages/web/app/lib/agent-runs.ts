export const RUNS = ["local", "cloud", "personal"] as const;
export const ONBOARDING_RUNS = RUNS.filter((run) => run !== "cloud");
export type Run = (typeof RUNS)[number];
