import { withClient } from "@braino/db";
import { readSessionIdentity } from "./session.server.js";

export interface CurrentUser {
  id: string;
  email: string;
  username: string;
  name: string;
  /** Whether they have a passkey or an authenticator app yet; without one,
   *  the root sends them to /secure-account (decision_01M644G6E43RGT50NFWW92CM08). */
  hasSecondFactor: boolean;
  /** Whether they gave a name; without one, the root sends them to /your-name
   *  once their account is secure. */
  hasName: boolean;
}

export async function getCurrentUser(request: Request): Promise<CurrentUser | null> {
  const identity = readSessionIdentity(request);
  if (!identity) return null;
  return withClient(async (client) => {
    const result = await client.query<CurrentUser>(
      `SELECT id, email, username, coalesce(name, username) AS name,
              (EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = users.id) OR
               EXISTS (SELECT 1 FROM authenticator_apps a WHERE a.user_id = users.id))
                AS "hasSecondFactor",
              coalesce(btrim(name), '') <> '' AS "hasName"
         FROM users
        WHERE id = $1 AND stamp = $2 AND deactivated_at IS NULL`,
      [identity.userId, identity.stamp],
    );
    return result.rows[0] ?? null;
  });
}
