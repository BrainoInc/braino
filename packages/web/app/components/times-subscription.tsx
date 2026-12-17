// What the links in a member's copy of The <Workspace> Times show (ported
// from hosted Braino's digest-subscription): how often they now get it, and
// the one click that changes it. No sign-in needed: the link's token names them.

import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";
import { Card, CardContent, CardHeader, CardTitle, NarrowPageMain } from "@braino/ui";
import { Link } from "react-router";

export type TimesSubscriptionView =
  | { state: "daily" | "weekly" | "off"; workspaceHandle: string; title: string; token: string }
  /** No longer a member of the workspace. */
  | { state: "gone" }
  /** The link's token was cut short or tampered with. */
  | { state: "invalid" };

const BUTTON =
  "neu-button rounded-md px-4 py-2.5 text-sm font-semibold text-foreground hover:opacity-90";

const TITLES: Record<TimesSubscriptionView["state"], string> = {
  daily: msg("You'll get it every day"),
  weekly: msg("You'll get it every Monday"),
  off: msg("You're unsubscribed"),
  gone: msg("You're no longer a member"),
  invalid: msg("This link doesn't work"),
};

export function TimesSubscription({ view }: { view: TimesSubscriptionView }) {
  const t = useT();
  return (
    <NarrowPageMain className="space-y-4 py-10">
      <Card>
        <CardHeader>
          <CardTitle>{t(TITLES[view.state])}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <Body view={view} />
        </CardContent>
      </Card>
    </NarrowPageMain>
  );
}

function Body({ view }: { view: TimesSubscriptionView }) {
  const t = useT();
  if (view.state === "invalid") {
    return <p>{t("The link is incomplete. Open it again from the email.")}</p>;
  }
  if (view.state === "gone") {
    return <p>{t("You left this workspace, so you won't get its newspaper.")}</p>;
  }
  const ws = view.workspaceHandle;
  const token = new URLSearchParams({ t: view.token });
  const to = (setting: string) => `/digest/${setting}?${token}`;
  const open = (
    <Link to="/" className="text-primary hover:underline">
      {t("Open {handle}", { handle: ws })}
    </Link>
  );
  if (view.state === "off") {
    return (
      <>
        <p>{t("You won't get {title} anymore.", { title: view.title })}</p>
        <p className="flex items-center gap-4">
          <Link to={to("daily")} className={BUTTON}>
            {t("Subscribe again")}
          </Link>
          {open}
        </p>
      </>
    );
  }
  const other = view.state === "daily" ? "weekly" : "daily";
  return (
    <>
      <p>
        {view.state === "daily"
          ? t("{title} comes out every morning and covers the day before in {handle}.", {
              title: view.title,
              handle: ws,
            })
          : t("{title} comes out on Monday mornings in {handle}.", {
              title: view.title,
              handle: ws,
            })}
      </p>
      <p className="flex items-center gap-4">
        <Link to={to(other)} className={BUTTON}>
          {t("{setting, select, weekly {Switch to weekly} other {Switch to daily}}", {
            setting: other,
          })}
        </Link>
        <Link to={to("unsubscribe")} className="hover:underline">
          {t("Unsubscribe")}
        </Link>
        {open}
      </p>
    </>
  );
}
