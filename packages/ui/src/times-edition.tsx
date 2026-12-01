import { useT } from "@braino/shared/i18n/react";
import type { ComponentType, ReactNode } from "react";
import { PageMain } from "./page.js";
import type { UiLinkProps } from "./plugin-manager.js";

export interface TimesEditionByline {
  username: string;
  name: string | null;
  via: string | null;
}

export interface TimesEditionStory {
  id: string;
  collectionHandle: string;
  nodeType: string;
  headline: string;
  takeaway: string;
  url: string;
  by: TimesEditionByline | null;
}

export interface TimesEditionNumbers {
  queries: number;
  writes: number;
  imports: number;
  agentPullRequests: number;
  viaBraino: number;
}

export interface TimesEditionViewProps {
  LinkComponent: ComponentType<UiLinkProps>;
  title: string;
  date: string;
  publicEdition: boolean;
  workspaceHandle: string;
  workspaceHref: string;
  startHref: string;
  stories: TimesEditionStory[];
  numbers: TimesEditionNumbers;
}

function personName(byline: TimesEditionByline): string {
  return byline.name?.trim() || `@${byline.username}`;
}

/** The canonical Times page. Products provide routes and edition data; the
 * hierarchy, bylines, metrics and newspaper presentation stay identical. */
export function TimesEditionView({
  LinkComponent,
  title,
  date,
  publicEdition,
  workspaceHandle,
  workspaceHref,
  startHref,
  stories,
  numbers,
}: TimesEditionViewProps) {
  const t = useT();
  const [lead, ...secondary] = stories.slice(0, 3);
  const briefs = stories.slice(3);
  const metricValues = {
    queries: numbers.queries,
    writes: numbers.writes,
    imports: numbers.imports,
    agentPullRequests: numbers.agentPullRequests,
    viaBraino: numbers.viaBraino,
  };
  const bylineLink = (username: string) => (children: ReactNode) => (
    <LinkComponent to={`/users/${encodeURIComponent(username)}`}>{children}</LinkComponent>
  );
  const story = (item: TimesEditionStory, size: "lead" | "story" | "brief") => (
    <article key={item.id} className={size === "brief" ? "space-y-0.5" : "space-y-1"}>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {item.nodeType} ·{" "}
        <LinkComponent to={`/${item.collectionHandle}`}>{item.collectionHandle}</LinkComponent>
      </p>
      <h2
        className={
          size === "lead"
            ? "font-serif text-3xl font-bold leading-tight"
            : size === "story"
              ? "font-serif text-xl font-bold leading-snug"
              : "font-serif text-base font-semibold"
        }
      >
        <a href={item.url} className="hover:underline">
          {item.headline}
        </a>
      </h2>
      {item.by ? (
        <p className="text-xs text-muted-foreground">
          {item.by.via
            ? t.rich("By <person>{name}</person> via {via}", {
                name: personName(item.by),
                via: item.by.via,
                person: bylineLink(item.by.username),
              })
            : t.rich("By <person>{name}</person>", {
                name: personName(item.by),
                person: bylineLink(item.by.username),
              })}
        </p>
      ) : null}
      {size !== "brief" && item.takeaway ? <p className="text-sm">{item.takeaway}</p> : null}
    </article>
  );

  return (
    <PageMain className="space-y-6 py-10">
      <header className="space-y-2 border-b-2 border-foreground pb-3 text-center">
        <h1 className="font-serif text-4xl font-black tracking-tight sm:text-6xl">{title}</h1>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {t("Daily edition")} · {date} ·{" "}
          <LinkComponent to={workspaceHref}>{workspaceHandle}</LinkComponent>
          {publicEdition ? ` · ${t("Public edition")}` : ""}
        </p>
      </header>

      {lead ? (
        <div className="space-y-6">
          {story(lead, "lead")}
          {secondary.length > 0 ? (
            <div className="grid gap-6 border-t border-border pt-4 sm:grid-cols-2">
              {secondary.map((item) => story(item, "story"))}
            </div>
          ) : null}
          {briefs.length > 0 ? (
            <section className="space-y-3 border-t border-border pt-4">
              <h2 className="text-sm font-semibold uppercase tracking-wide">{t("In brief")}</h2>
              {briefs.map((item) => story(item, "brief"))}
            </section>
          ) : null}
        </div>
      ) : (
        <p className="text-center font-serif text-xl">
          {publicEdition
            ? t("Nothing on the front page anyone may read that day.")
            : t("Nothing on the front page that day.")}
        </p>
      )}

      <p className="border-t border-border pt-3 text-xs text-muted-foreground">
        {numbers.agentPullRequests > 0
          ? t(
              "{queries, plural, one {# query} other {# queries}} · {writes, plural, one {# write} other {# writes}} · {imports, plural, one {# import} other {# imports}} · {agentPullRequests, plural, one {# agent pull request} other {# agent pull requests}} · {viaBraino} through Braino the day before",
              metricValues,
            )
          : t(
              "{queries, plural, one {# query} other {# queries}} · {writes, plural, one {# write} other {# writes}} · {imports, plural, one {# import} other {# imports}} the day before",
              metricValues,
            )}
      </p>
      <footer className="text-center text-sm">
        <LinkComponent to={startHref}>
          {t("{title} is printed by Braino. Start your team's paper", { title })}
        </LinkComponent>
      </footer>
    </PageMain>
  );
}
