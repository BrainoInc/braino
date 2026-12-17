import { getCurrentUser } from "~/lib/current-user.server";
import { addOptions, assertionOptions } from "~/lib/passkeys.server";
import { isPendingApproval } from "~/lib/phone-approval.server";
import { SIGN_IN_AGAIN, signingIn } from "~/lib/second-factor.server";

/**
 * POST /passkey-options — the first half of a passkey ceremony
 * (decision_01M644H6QSMTTBBFT0JAR8TEDM), ported from Hosted Braino: the options
 * the browser's passkey provider needs, with a cookie holding their challenge
 * for the page's action to check.
 *
 *   { kind: "use" }             use one of the person's passkeys: on
 *                               /sign-in/confirm after their password, or
 *                               signed in, to confirm a new password
 *   { kind: "use", approval }   on a phone, to approve the sign-in the code
 *                               names (/sign-in/approve)
 *   { kind: "add" }             add one to the account signed in
 */
export async function action({ request }: { request: Request }) {
  const body = (await request.json().catch(() => null)) as {
    kind?: unknown;
    approval?: unknown;
  } | null;
  if (body?.kind === "use") {
    // Only a browser that just took a password, someone signed in, or a phone
    // holding a waiting approval's code starts a ceremony that uses a passkey.
    const allowed =
      (await signingIn(request)) ||
      (await getCurrentUser(request)) ||
      (typeof body.approval === "string" && (await isPendingApproval(body.approval)));
    if (!allowed) return Response.json({ error: SIGN_IN_AGAIN }, { status: 401 });
    return assertionOptions(request);
  }
  if (body?.kind !== "add") return Response.json({ error: "Unknown kind." }, { status: 400 });
  const me = await getCurrentUser(request);
  if (!me) return Response.json({ error: SIGN_IN_AGAIN }, { status: 401 });
  return addOptions(request, { userId: me.id, email: me.email });
}
