// GET|POST /digest/daily|weekly|unsubscribe?t=<token>: the links in a
// member's copy of The <Workspace> Times (ported from hosted Braino,
// decision_01M652ETR2916951514W1EKQCG). Opening one sets how often they get it
// in one click, without signing in, and offers the other choices. A mail
// client's one-click unsubscribe (List-Unsubscribe-Post) POSTs here.
import { withClient } from "@braino/db";
import {
  type TimesSubscriptionSetting,
  readTimesSubscriptionToken,
  setTimesSubscription,
} from "@braino/host";
import { TimesSubscription, type TimesSubscriptionView } from "~/components/times-subscription";
import { metaTranslator } from "~/locales/catalog";

/** What each link sets. */
const SETTINGS = new Map<string, TimesSubscriptionSetting>([
  ["daily", "daily"],
  ["weekly", "weekly"],
  ["unsubscribe", "off"],
]);

export function meta({ matches }: { matches: Parameters<typeof metaTranslator>[0] }) {
  const t = metaTranslator(matches);
  return [{ title: t("Braino Times · Braino") }];
}

type Args = { request: Request; params: { setting?: string } };

export async function loader(args: Args) {
  return set(args);
}

export async function action(args: Args) {
  return set(args);
}

function encryptionKey(): string {
  const value = process.env.DOCO_ENCRYPTION_KEY?.trim();
  if (!value || value.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY must contain at least 32 characters.");
  }
  return value;
}

async function set({ request, params }: Args): Promise<TimesSubscriptionView> {
  const setting = SETTINGS.get(params.setting ?? "");
  if (!setting) throw new Response("Not found", { status: 404 });
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const member = readTimesSubscriptionToken(token, encryptionKey());
  if (!member) return { state: "invalid" };
  const workspace = await withClient((client) =>
    setTimesSubscription(client, { ...member, setting }),
  );
  return workspace ? { state: setting, ...workspace, token } : { state: "gone" };
}

export default function Digest({
  loaderData,
  actionData,
}: {
  loaderData: TimesSubscriptionView;
  actionData?: TimesSubscriptionView;
}) {
  return <TimesSubscription view={actionData ?? loaderData} />;
}
