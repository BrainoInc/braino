// A person's name, ported from Hosted Braino's lib/account.server.ts and
// lib/person.ts. Everyone has one, for their initials wherever Braino draws
// them (Alexander, 2026-11-16: "Every person needs to have a name.").
import { setUserName } from "@braino/db";
import { MAX_NAME_LENGTH, NAME_RULE } from "./person-name";

/** Names person `userId` `wanted`, trimmed, with each run of spaces one. A
 *  blank one is refused. */
export async function changeName(
  userId: string,
  wanted: string,
): Promise<{ name: string } | { error: string }> {
  const name = wanted.trim().replace(/\s+/g, " ");
  if (!name || name.length > MAX_NAME_LENGTH) return { error: NAME_RULE };
  await setUserName(userId, name);
  return { name };
}
