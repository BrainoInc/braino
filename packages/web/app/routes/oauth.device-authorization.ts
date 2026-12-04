// POST /oauth/device_authorization: start a device authorization grant (RFC
// 8628) for a command that can't take a redirect, as `braino connect` signs
// in. It answers a device code the command polls /oauth/token with, and the
// short user code its person enters at /device.
import { withClient } from "@braino/db";
import { McpOauthError, startMcpDeviceAuthorization } from "@braino/host";
import { publicOrigin } from "~/lib/public-origin.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";

function error(code: string, description: string, status = 400) {
  return Response.json(
    { error: code, error_description: description },
    { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
  );
}

export async function action({ request }: { request: Request }) {
  if (request.method !== "POST") return error("invalid_request", "POST required", 405);
  try {
    const form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
    const clientId = form.get("client_id");
    if (typeof clientId !== "string" || !clientId) {
      return error("invalid_request", "client_id is required");
    }
    const started = await withClient((client) => startMcpDeviceAuthorization(client, { clientId }));
    const verification = `${publicOrigin(request)}/device`;
    return Response.json(
      {
        device_code: started.deviceCode,
        user_code: started.userCode,
        verification_uri: verification,
        verification_uri_complete: `${verification}?user_code=${started.userCode}`,
        expires_in: started.expiresIn,
        interval: started.interval,
      },
      { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } },
    );
  } catch (caught) {
    if (caught instanceof RequestBodyError) {
      return error("invalid_request", caught.message, caught.status);
    }
    if (caught instanceof McpOauthError) {
      return error(caught.code, caught.message, caught.code === "invalid_client" ? 401 : 400);
    }
    throw caught;
  }
}

export function loader() {
  return error("invalid_request", "POST required", 405);
}
