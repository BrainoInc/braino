import { msg } from "@braino/shared/i18n";

/** One repository permission a self-made GitHub App asks for. */
export interface OwnAppPermission {
  /** GitHub's own name for the permission, shown as GitHub shows it. */
  name: string;
  /** English, marked for translation: show it with `t(access)`. */
  access: string;
}

const READ = msg("Read-only");
const WRITE = msg("Read and write");

/** GitHub's event names, as its App settings page lists them. */
export const OWN_APP_EVENTS = ["Issues", "Pull request", "Pull request review", "Push"] as const;

/**
 * The repository permissions a team's own GitHub App needs. Syncing code,
 * issues and pull requests only reads. Two things write, and only an App that
 * does them asks to: the auditor publishes a check and reviews a pull
 * request; and adding Braino's hook to a connected repository
 * (lib/connect-repository.server.ts; Okiemute, 2026-12-25) commits a branch
 * and opens a pull request from it. Pure.
 */
export function ownAppPermissions(auditor: boolean, hook: boolean): OwnAppPermission[] {
  return [
    { name: "Metadata", access: READ },
    { name: "Contents", access: hook ? WRITE : READ },
    { name: "Issues", access: READ },
    { name: "Pull requests", access: auditor || hook ? WRITE : READ },
    ...(auditor ? [{ name: "Checks", access: WRITE }] : []),
  ];
}

/**
 * The gateway's origin from what the owner typed, or null until it is a
 * public HTTPS address: GitHub only delivers to one. Pure.
 */
export function gatewayOrigin(typed: string): string | null {
  try {
    const url = new URL(typed.trim());
    return url.protocol === "https:" && url.hostname.includes(".") ? url.origin : null;
  } catch {
    return null;
  }
}

/** The addresses the App's settings on GitHub point at, on that gateway. */
export function ownAppAddresses(origin: string): { setup: string; webhook: string } {
  return {
    setup: `${origin}/v1/providers/github/setup`,
    webhook: `${origin}/v1/providers/github/events`,
  };
}
