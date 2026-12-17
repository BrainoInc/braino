// A person's name, ported from Hosted Braino's lib/account.server.ts and
// lib/person.ts. Everyone has one, for their initials wherever Braino draws
// them (Alexander, 2026-11-16: "Every person needs to have a name.").
import { msg } from "@braino/shared/i18n";

export const MAX_NAME_LENGTH = 100;

export const NAME_RULE = msg("Type your name, up to 100 characters.");

/** A guess at someone's name from their email's part before the @, or from
 *  their username when they have no email, for them to correct:
 *  "ana.maria_ruiz+work@…" is "Ana Maria Ruiz". */
export function guessName(emailOrUsername: string): string {
  const at = emailOrUsername.lastIndexOf("@");
  const local = (at < 0 ? emailOrUsername : emailOrUsername.slice(0, at)).replace(/\+.*$/, "");
  return local
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .map((word) => word.charAt(0).toLocaleUpperCase() + word.slice(1))
    .join(" ")
    .slice(0, MAX_NAME_LENGTH);
}

/** A person's profile, /users/<username> (routes/users.$username.tsx). */
export function profilePath(username: string): string {
  return `/users/${encodeURIComponent(username)}`;
}
