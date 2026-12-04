// POST /oauth/revoke: revoke an access or refresh token (RFC 7009), as
// `braino connect` forgets its browser sign-in once it has the hook's token.
// It answers 200 for a token Braino doesn't know too, as the RFC asks.
import { withClient } from "@braino/db";
import { revokeMcpOauthToken } from "@braino/host";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";

function error(code: string, description: string, status = 400) {
  return Response.json({ error: code, error_description: description }, { status });
}

export async function action({ request }: { request: Request }) {
  if (request.method !== "POST") return error("invalid_request", "POST required", 405);
  try {
    const form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
    const token = form.get("token");
    if (typeof token !== "string" || !token) return error("invalid_request", "token is required");
    await withClient((client) => revokeMcpOauthToken(client, token));
    return new Response(null, { status: 200 });
  } catch (caught) {
    if (caught instanceof RequestBodyError) {
      return error("invalid_request", caught.message, caught.status);
    }
    throw caught;
  }
}

export function loader() {
  return error("invalid_request", "POST required", 405);
}
