import { msg } from "@braino/shared/i18n";
import { APPROVAL_GONE, approvalStatus, startApproval } from "~/lib/phone-approval.server";
import { SIGN_IN_AGAIN, signingIn } from "~/lib/second-factor.server";

/**
 * /sign-in/phone — the computer's side of approving a sign-in from a phone
 * (lib/phone-approval.server.ts), ported from Hosted Braino's
 * routes/sign-in.phone.tsx.
 *
 *   POST          the QR code /sign-in/confirm shows, for the account whose
 *                 password this browser just took, if it has a passkey
 *   GET ?token=   whether the phone has approved it yet: waiting, approved
 *                 or gone, with what to say; the page asks every two seconds
 *
 * Only that page's own script reads these answers, and it shows each `error`
 * with `t`, so they are marked for translation like a page's words.
 */
export async function action({ request }: { request: Request }) {
  const account = await signingIn(request);
  if (!account) return Response.json({ error: SIGN_IN_AGAIN }, { status: 401 });
  if (!account.hasPasskey) {
    return Response.json(
      { error: msg("This account has no passkey to approve with.") },
      { status: 400 },
    );
  }
  return Response.json(await startApproval(request, account.id), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function loader({ request }: { request: Request }) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const status = await approvalStatus(token);
  return Response.json(status === "gone" ? { status, error: APPROVAL_GONE } : { status }, {
    headers: { "Cache-Control": "no-store" },
  });
}
