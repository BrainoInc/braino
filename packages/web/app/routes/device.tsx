// GET + POST /device: where a person allows a command that signs in with the
// device authorization grant (RFC 8628), as `braino connect` does. The command
// opens this page with its code (?user_code=…), or shows the code for the
// person to enter here. Signed in, they allow it, or not, for this instance's
// workspace, as /oauth/authorize asks an agent's client; the command's next
// poll of /oauth/token gets its tokens, or the refusal.
import { withClient } from "@braino/db";
import {
  McpOauthError,
  decideMcpDeviceAuthorization,
  getMcpDeviceAuthorization,
  getSingleWorkspaceState,
} from "@braino/host";
import { type ReactTranslator, useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@braino/ui";
import { NarrowPageMain } from "@braino/ui";
import { Form, Link, redirect, useLoaderData } from "react-router";
import { getCurrentUser } from "~/lib/current-user.server";
import {
  MAX_FORM_BODY_BYTES,
  RequestBodyError,
  readBoundedUrlEncodedForm,
} from "~/lib/request-body.server";
import { metaTranslator } from "~/locales/catalog";

type Stage = "enter-code" | "unknown" | "approve" | "approved" | "denied" | "expired";

interface DeviceView {
  stage: Stage;
  userCode: string;
  clientName?: string;
  workspace?: string;
}

const here = (userCode: string) => `/device?user_code=${encodeURIComponent(userCode)}`;

export async function loader({ request }: { request: Request }): Promise<DeviceView> {
  const userCode = (new URL(request.url).searchParams.get("user_code") ?? "").trim();
  if (!userCode) return { stage: "enter-code", userCode: "" };
  const found = await withClient((client) => getMcpDeviceAuthorization(client, userCode));
  if (!found) return { stage: "unknown", userCode };
  if (found.status !== "pending") return { stage: found.status, userCode };
  const user = await getCurrentUser(request);
  if (!user) throw redirect(`/?next=${encodeURIComponent(here(userCode))}`);
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw new Response("Finish Braino setup first.", { status: 409 });
  return {
    stage: "approve",
    userCode,
    clientName: found.clientName,
    workspace: state.workspace.name,
  };
}

export async function action({ request }: { request: Request }) {
  let form: FormData;
  try {
    form = await readBoundedUrlEncodedForm(request, MAX_FORM_BODY_BYTES);
  } catch (caught) {
    if (caught instanceof RequestBodyError) {
      throw new Response(caught.message, { status: caught.status });
    }
    throw caught;
  }
  const userCode = String(form.get("user_code") ?? "").trim();
  if (!userCode) throw new Response("user_code is required", { status: 400 });
  const decision = form.get("decision");
  // Entering the code only looks it up.
  if (decision !== "allow" && decision !== "deny") return redirect(here(userCode));
  const user = await getCurrentUser(request);
  if (!user) throw new Response("Sign in first.", { status: 401 });
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) throw new Response("Finish Braino setup first.", { status: 409 });
  try {
    await withClient((client) =>
      decideMcpDeviceAuthorization(client, {
        userCode,
        userId: user.id,
        workspaceId: state.workspace.id,
        allow: decision === "allow",
      }),
    );
  } catch (caught) {
    // A code that expired or was answered meanwhile shows as it now stands.
    if (!(caught instanceof McpOauthError)) throw caught;
  }
  return redirect(here(userCode));
}

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Connect an agent · Braino") }];
}

export default function DevicePage() {
  const data = useLoaderData() as DeviceView;
  const t = useT();
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <nav className="font-mono text-[11px] text-muted-foreground">
        <Link to="/">{"Braino"}</Link> <span aria-hidden>›</span> {t("Connect an agent")}
      </nav>
      <Card>{stage(data, t)}</Card>
    </NarrowPageMain>
  );
}

const button = "neu-button rounded-md px-4 py-2 text-sm font-semibold";

function stage(data: DeviceView, t: ReactTranslator) {
  if (data.stage === "approve") {
    return (
      <>
        <CardHeader>
          <CardTitle>{t("Connect {client}", { client: data.clientName ?? "" })}</CardTitle>
          <CardDescription>
            {t("Allow this client to use the {workspace} workspace on this Braino instance.", {
              workspace: data.workspace ?? "",
            })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm">
            {t("Allow it only if your command shows the code {code}.", { code: data.userCode })}
          </p>
          <Form method="post" className="mt-4 flex gap-2">
            <input type="hidden" name="user_code" value={data.userCode} />
            <button
              type="submit"
              name="decision"
              value="allow"
              className={`${button} bg-primary text-primary-foreground`}
            >
              {t("Allow")}
            </button>
            <button type="submit" name="decision" value="deny" className={button}>
              {t("Cancel")}
            </button>
          </Form>
        </CardContent>
      </>
    );
  }
  if (data.stage === "enter-code" || data.stage === "unknown") {
    return (
      <>
        <CardHeader>
          <CardTitle>{t("Connect an agent")}</CardTitle>
          <CardDescription>
            {data.stage === "unknown"
              ? t("That code isn't one Braino knows. Check the code your command showed you.")
              : t("Enter the code your command showed you.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Form method="post" className="flex gap-2">
            <input
              type="text"
              name="user_code"
              defaultValue={data.userCode}
              autoComplete="off"
              spellCheck={false}
              required
              placeholder={"BCDF-GHJK"}
              aria-label={t("Code")}
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 font-mono uppercase tracking-widest"
            />
            <button type="submit" className={`${button} bg-primary text-primary-foreground`}>
              {t("Continue")}
            </button>
          </Form>
        </CardContent>
      </>
    );
  }
  const message =
    data.stage === "approved"
      ? t("Connected. Go back to your command: it carries on by itself.")
      : data.stage === "denied"
        ? t("Not connected. Your command stops without changing anything.")
        : t("This code expired. Run your command again for a new one.");
  return (
    <CardHeader>
      <CardTitle>{t("Connect an agent")}</CardTitle>
      <CardDescription>{message}</CardDescription>
    </CardHeader>
  );
}
