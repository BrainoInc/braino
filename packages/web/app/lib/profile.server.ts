// A person's profile, /users/<username> (routes/users.$username.tsx), ported
// from Hosted Braino's lib/profile.server.ts and the username change in its
// lib/account.server.ts. Hosted's profile also shows what the person did,
// each day of the year and their latest writes; that needs the activity
// rollup open Braino doesn't have yet, so this is who they are alone.
import { withClient } from "@braino/db";
import { msg } from "@braino/shared/i18n";

export interface Profile {
  person: { id: string; username: string; name: string | null };
  /** Whether its person made it public, for anyone to see signed out. */
  publicProfile: boolean;
}

/** The profile of the active person named `username`, in any case, or null
 *  when nobody active has that name. */
export async function loadProfile(username: string): Promise<Profile | null> {
  const row = (
    await withClient((c) =>
      c.query<{ id: string; username: string; name: string | null; public_profile: boolean }>(
        `SELECT id, username, name, public_profile FROM users
          WHERE lower(username) = lower($1) AND deactivated_at IS NULL`,
        [username],
      ),
    )
  ).rows[0];
  if (!row) return null;
  const { public_profile: publicProfile, ...person } = row;
  return { person, publicProfile };
}

export const USERNAME_RULE = msg(
  "A username is up to 39 lowercase letters (a to z), digits, hyphens and underscores, starting with a letter or a digit.",
);
export const USERNAME_TAKEN = msg("Someone already has that username.");

/** The rule open Braino's setup and invitations already follow for a
 *  username (Hosted Braino follows GitHub's), at most 39 characters. */
const USERNAME = /^[a-z0-9][a-z0-9_-]{0,38}$/;

/** Renames person `userId` to `wanted`, trimmed and lowercased, when it follows
 *  the rule and nobody else has it in any case. Every link to their profile
 *  follows the new name; the old one names nobody. */
export async function changeUsername(
  userId: string,
  wanted: string,
): Promise<{ username: string } | { error: string }> {
  const username = wanted.trim().toLowerCase();
  if (!USERNAME.test(username)) return { error: USERNAME_RULE };
  try {
    await withClient((c) =>
      c.query("UPDATE users SET username = $2, updated_at = now() WHERE id = $1", [
        userId,
        username,
      ]),
    );
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "23505") return { error: USERNAME_TAKEN };
    throw err;
  }
  return { username };
}
