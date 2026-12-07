import {
  COLLECTION_USE_CASES,
  type CollectionListing,
  type CollectionUseCase,
  collectionUseCase,
  parseCollectionListing,
} from "@braino/plugin-runtime";
import { useT } from "@braino/shared/i18n/react";
import { type ComponentType, type ReactNode, useState } from "react";
import { Card, CardContent } from "./card.js";
import { classes } from "./classes.js";
import { LOGOS, type LogoId } from "./logos.js";

/**
 * The collections a workspace can add, and one collection's own page: what
 * records it keeps, how its app fills it, the policies its agents follow, and
 * what it needs. Shared by Braino Open, hosted Braino and the public
 * directory; each passes the collections from the catalog (`@braino/host`'s
 * collection-catalog) and how to link to and add one.
 */
export interface CatalogCollection {
  id: string;
  name: string;
  description: string;
  publisher: string;
  support: "official" | "partner" | "community";
  /** What it's for; Add a collection lists collections under their use case. */
  useCase: CollectionUseCase;
  /** The app that fills it; none for a collection people and agents write. */
  app?: string;
  keywords: readonly string[];
  records: readonly { name: string; description: string }[];
  policies: readonly string[];
  /** Which of the app's record types becomes which record. */
  map: readonly { from: string; to: string }[];
  /** Workspaces that added it, when the directory knows; shown once there are some. */
  installs?: number;
}

/** What the page shows of a collection listing, with how the catalog lists it. */
export function catalogCollection(
  listing: Readonly<CollectionListing>,
  page: { support: CatalogCollection["support"]; categories: readonly string[]; installs?: number },
): CatalogCollection {
  const useCase = collectionUseCase(page.categories);
  if (!useCase) {
    throw new Error(
      `Name the collection's use case as its one category: ${COLLECTION_USE_CASES.join(", ")}.`,
    );
  }
  return {
    id: listing.id,
    name: listing.name,
    description: listing.description,
    publisher: listing.publisher,
    support: page.support,
    useCase,
    ...(listing.fillsFrom ? { app: listing.fillsFrom.app } : {}),
    keywords: listing.keywords,
    records: listing.records.map(({ name, description }) => ({ name, description })),
    policies: listing.policies,
    map: Object.entries(listing.fillsFrom?.map ?? {}).map(([from, to]) => ({ from, to })),
    ...(page.installs ? { installs: page.installs } : {}),
  };
}

/** A publisher's collection.json as its page would show it, or why it isn't valid. */
export function previewCollection(json: string): CatalogCollection | string {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return "collection.json isn't valid JSON.";
  }
  try {
    const listing = (value as { listing?: { categories?: unknown } } | null)?.listing;
    const categories = Array.isArray(listing?.categories) ? listing.categories.map(String) : [];
    return catalogCollection(parseCollectionListing(value), { support: "community", categories });
  } catch (error) {
    return error instanceof Error ? error.message : "collection.json isn't valid.";
  }
}

type LinkComponent = ComponentType<{ to: string; className?: string; children: ReactNode }>;

function Anchor({ to, ...props }: { to: string; className?: string; children: ReactNode }) {
  return <a href={to} {...props} />;
}

const APP_LOGOS: Record<string, LogoId> = {
  Slack: "slack",
  Notion: "notion",
  "Google Drive": "google-drive",
  GitHub: "github",
};

export function CollectionLogo({
  collection,
  large,
}: {
  collection: Pick<CatalogCollection, "app" | "name">;
  large?: boolean;
}) {
  const brand = collection.app ? APP_LOGOS[collection.app] : undefined;
  const size = large ? "size-14 rounded-2xl" : "size-10 rounded-xl";
  if (brand) {
    const logo = LOGOS[brand];
    return (
      <span
        aria-hidden="true"
        className={classes("flex shrink-0 items-center justify-center shadow-sm", size)}
        style={{ backgroundColor: logo.color }}
      >
        <svg viewBox="0 0 24 24" className={classes("fill-white", large ? "size-8" : "size-6")}>
          <title>{logo.name}</title>
          <path d={logo.path} />
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={classes(
        "neu-surface flex shrink-0 items-center justify-center bg-card font-semibold text-primary",
        size,
        large ? "text-2xl" : "text-base",
      )}
    >
      {(collection.app ?? collection.name).slice(0, 1)}
    </span>
  );
}

export function SupportBadge({ support }: { support: CatalogCollection["support"] }) {
  const t = useT();
  return (
    <span
      className={classes(
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
        support === "official" ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      {support === "official"
        ? t("Official")
        : support === "partner"
          ? t("Partner")
          : t("Community")}
    </span>
  );
}

export function SourceLine({ collection }: { collection: CatalogCollection }) {
  const t = useT();
  return (
    <span className="text-[11px] text-muted-foreground">
      {collection.app
        ? t("Fills from {app} · by {publisher}", {
            app: collection.app,
            publisher: collection.publisher,
          })
        : t("You and your agents write it · by {publisher}", { publisher: collection.publisher })}
    </span>
  );
}

type Translate = ReturnType<typeof useT>;

/** A use case's name and what its collections keep, in the reader's language. */
export function useCaseCopy(
  t: Translate,
  useCase: CollectionUseCase,
): { name: string; about: string } {
  switch (useCase) {
    case "Team communication":
      return {
        name: t("Team communication"),
        about: t("What your team says in chat, searchable next to everything else."),
      };
    case "Version control":
      return {
        name: t("Version control"),
        about: t("Your code and the pull requests that change it."),
      };
    case "Issue tracking":
      return { name: t("Issue tracking"), about: t("Issues and bugs, from report to fix.") };
    case "Meetings":
      return {
        name: t("Meetings"),
        about: t("What was said in meetings, and who took which action."),
      };
    case "Docs and notes":
      return {
        name: t("Docs and notes"),
        about: t("Specs, plans and notes, wherever your team writes them."),
      };
    case "Decisions":
      return { name: t("Decisions"), about: t("What was decided, why, and what it replaced.") };
    case "Product ideas":
      return {
        name: t("Product ideas"),
        about: t("Ideas, the demand behind them, and what became of each."),
      };
    case "Testing":
      return {
        name: t("Testing"),
        about: t("Test scenarios and AI evals, and every run of them."),
      };
    case "How your team works":
      return {
        name: t("How your team works"),
        about: t("Who does what, how work flows, and the words you share."),
      };
    case "Agents":
      return {
        name: t("Agents"),
        about: t("What your agents were asked and what came of it."),
      };
  }
}

/** Each use case's icon, drawn as strokes on a 24-unit grid. */
const USE_CASE_ICONS: Record<CollectionUseCase, readonly string[]> = {
  "Team communication": [
    "M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z",
    "M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1",
  ],
  "Version control": [
    "M6 3v12",
    "M21 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    "M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    "M18 9a9 9 0 0 1-9 9",
  ],
  "Issue tracking": [
    "m8 2 1.88 1.88",
    "M14.12 3.88 16 2",
    "M9 7.13v-1a3 3 0 1 1 6 0v1",
    "M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6",
    "M12 20v-9",
    "M6.53 9C4.6 8.8 3 7.1 3 5",
    "M6 13H2",
    "M3 21c0-2.1 1.7-3.9 3.8-4",
    "M20.97 5c0 2.1-1.6 3.8-3.5 4",
    "M22 13h-4",
    "M17.2 17c2.1.1 3.8 1.9 3.8 4",
  ],
  Meetings: [
    "m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5",
    "M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
  ],
  "Docs and notes": [
    "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",
    "M14 2v4a2 2 0 0 0 2 2h4",
    "M10 9H8",
    "M16 13H8",
    "M16 17H8",
  ],
  Decisions: [
    "m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z",
    "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z",
    "M7 21h10",
    "M12 3v18",
    "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2",
  ],
  "Product ideas": [
    "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5",
    "M9 18h6",
    "M10 22h4",
  ],
  Testing: [
    "M10 2v7.53a2 2 0 0 1-.21.9L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.07-10.13A2 2 0 0 1 14 9.53V2",
    "M8.5 2h7",
    "M7 16h10",
  ],
  "How your team works": [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M16 3.13a4 4 0 0 1 0 7.75",
  ],
  Agents: [
    "M12 8V4H8",
    "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M2 14h2",
    "M20 14h2",
    "M15 13v2",
    "M9 13v2",
  ],
};

function Strokes({ paths, className }: { paths: readonly string[]; className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

const SEARCH_ICON = ["M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0", "m21 21-4.3-4.3"];

/** A use case's icon, name and what it keeps; `children` sit at its end. */
export function UseCaseHeading({
  useCase,
  children,
}: {
  useCase: CollectionUseCase;
  children?: ReactNode;
}) {
  const t = useT();
  const { name, about } = useCaseCopy(t, useCase);
  return (
    <div className="flex items-center gap-3">
      <span className="neu-surface inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-primary">
        <Strokes paths={USE_CASE_ICONS[useCase]} className="size-4.5" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-semibold">{name}</h2>
        <p className="text-[11px] text-muted-foreground">{about}</p>
      </div>
      {children}
    </div>
  );
}

function matches(collection: CatalogCollection, words: string, t: Translate): boolean {
  if (!words) return true;
  const text = [
    collection.name,
    collection.description,
    collection.app ?? "",
    collection.publisher,
    useCaseCopy(t, collection.useCase).name,
    ...collection.keywords,
  ]
    .join(" ")
    .toLowerCase();
  return words
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

/** Collections under their use cases, in the order use cases are listed, each in catalog order. */
export function byUseCase<C extends { useCase: CollectionUseCase }>(
  collections: readonly C[],
): { useCase: CollectionUseCase; collections: C[] }[] {
  return COLLECTION_USE_CASES.map((useCase) => ({
    useCase,
    collections: collections.filter((c) => c.useCase === useCase),
  })).filter((group) => group.collections.length > 0);
}

/** How many of a use case's collections show before someone searches it. */
const FIRST = 3;

/**
 * One use case: its heading, its first collections, and Search more, which
 * finds the rest of its collections in place. `keep` are ids that stay shown
 * however the search goes, such as those someone has checked.
 */
export function UseCaseSection({
  useCase,
  collections,
  keep = [],
  aside,
  row,
}: {
  useCase: CollectionUseCase;
  collections: readonly CatalogCollection[];
  keep?: readonly string[];
  aside?: ReactNode;
  row: (collection: CatalogCollection) => ReactNode;
}) {
  const t = useT();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const words = query.trim();
  const first = collections.slice(0, FIRST).map((c) => c.id);
  const found = (c: CatalogCollection) => searching && words !== "" && matches(c, words, t);
  const shown = collections.filter((c) => first.includes(c.id) || keep.includes(c.id) || found(c));
  const hidden = collections.length - shown.length;
  const { name } = useCaseCopy(t, useCase);
  return (
    <div className="space-y-1">
      <UseCaseHeading useCase={useCase}>{aside}</UseCaseHeading>
      <ul className="divide-y divide-border ps-12">
        {shown.map((collection) => (
          <li key={collection.id}>{row(collection)}</li>
        ))}
      </ul>
      <div className="ps-12 py-1">
        {searching ? (
          <label className="neu-well flex items-center gap-2 rounded-md px-2.5 py-1.5">
            <Strokes paths={SEARCH_ICON} className="size-3.5 text-muted-foreground" />
            <span className="sr-only">{t("Search {useCase}", { useCase: name })}</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
                if (event.key === "Escape") setSearching(false);
              }}
              placeholder={t("Another app for {useCase}", { useCase: name })}
              // biome-ignore lint/a11y/noAutofocus: it opens because Search more was pressed
              autoFocus
              className="flex-1 border-0 bg-transparent text-xs text-foreground shadow-none outline-none"
            />
            {words && !collections.some((c) => !first.includes(c.id) && found(c)) ? (
              <span className="text-[11px] text-muted-foreground">{t("Nothing else yet")}</span>
            ) : null}
          </label>
        ) : (
          <button
            type="button"
            onClick={() => setSearching(true)}
            className="inline-flex items-center gap-1.5 rounded-md py-1 text-xs text-primary"
          >
            <Strokes paths={SEARCH_ICON} className="size-3.5" />
            {hidden > 0
              ? t("{count, plural, other {Search # more}}", { count: hidden })
              : t("Search more")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * One collection in a list: what it is, who publishes it and what fills it.
 * With `choose`, a checkbox picks it, named `collection` for the host's form,
 * and its name opens its page; without, the whole row opens its page.
 */
export function CollectionRow({
  collection,
  href,
  LinkComponent = Anchor,
  choose,
}: {
  collection: CatalogCollection;
  href?: string;
  LinkComponent?: LinkComponent;
  choose?: { checked: boolean; onChange: () => void };
}) {
  const t = useT();
  const name = <span className="text-sm font-semibold">{collection.name}</span>;
  const about = (
    <>
      <span className="block truncate text-xs text-foreground/80">{collection.description}</span>
      <SourceLine collection={collection} />
    </>
  );
  if (!choose) {
    return (
      <LinkComponent
        to={href ?? "#"}
        className="flex items-center gap-3 py-3 text-foreground no-underline hover:no-underline"
      >
        <CollectionLogo collection={collection} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            {name}
            <SupportBadge support={collection.support} />
          </span>
          {about}
        </span>
      </LinkComponent>
    );
  }
  return (
    <label className="flex cursor-pointer items-center gap-3 py-3">
      <CollectionLogo collection={collection} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          {href ? (
            <LinkComponent to={href} className="text-foreground">
              {name}
            </LinkComponent>
          ) : (
            name
          )}
          <SupportBadge support={collection.support} />
        </span>
        {about}
      </span>
      <input
        type="checkbox"
        name="collection"
        value={collection.id}
        checked={choose.checked}
        onChange={choose.onChange}
        className="size-4 accent-[var(--primary)]"
        aria-label={t("Select {collection}", { collection: collection.name })}
      />
    </label>
  );
}

/**
 * Every collection a workspace can add, Braino's own and the marketplace's,
 * under what it's for. The search finds one across every use case; each use
 * case's Search more finds the rest of its own. With `onSelectedChange`,
 * people pick several and the host's form adds them; without, each row opens
 * its collection's page.
 */
export function CollectionCatalog({
  collections,
  hrefFor,
  initialQuery = "",
  LinkComponent = Anchor,
  selected = [],
  onSelectedChange,
}: {
  collections: readonly CatalogCollection[];
  hrefFor: (collection: CatalogCollection) => string;
  initialQuery?: string;
  LinkComponent?: LinkComponent;
  selected?: readonly string[];
  onSelectedChange?: (ids: string[]) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState(initialQuery);
  const words = query.trim();
  const groups = byUseCase(collections.filter((c) => matches(c, words, t)));
  return (
    <section className="space-y-4">
      <label className="neu-well flex items-center gap-2 rounded-lg px-3 py-2.5">
        <span className="sr-only">{t("Search collections")}</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          placeholder={t("An app you use, or what you want to keep track of")}
          className="flex-1 border-0 bg-transparent text-sm text-foreground shadow-none outline-none"
        />
      </label>
      {groups.length ? (
        groups.map(({ useCase, collections: inUseCase }) => (
          <Card key={useCase}>
            <CardContent className="pt-4 pb-2">
              <UseCaseSection
                useCase={useCase}
                collections={inUseCase}
                // A search across every use case shows every match; what's
                // picked stays in view.
                keep={words ? inUseCase.map((c) => c.id) : selected}
                row={(collection) => (
                  <CollectionRow
                    collection={collection}
                    href={hrefFor(collection)}
                    LinkComponent={LinkComponent}
                    {...(onSelectedChange
                      ? {
                          choose: {
                            checked: selected.includes(collection.id),
                            onChange: () =>
                              onSelectedChange(
                                selected.includes(collection.id)
                                  ? selected.filter((id) => id !== collection.id)
                                  : [...selected, collection.id],
                              ),
                          },
                        }
                      : {})}
                  />
                )}
              />
            </CardContent>
          </Card>
        ))
      ) : (
        <p className="py-6 text-center text-sm">
          {t("No collection matches “{query}” yet.", { query: words })}
        </p>
      )}
    </section>
  );
}

/** One collection before it is added. `action` is the host's Add button or form. */
export function CollectionPage({
  collection,
  action,
}: {
  collection: CatalogCollection;
  action?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-4">
        <CollectionLogo collection={collection} large />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{collection.name}</h1>
            <SupportBadge support={collection.support} />
          </div>
          <p className="text-sm text-foreground/80">{collection.description}</p>
          <div className="flex flex-wrap items-center gap-3">
            <SourceLine collection={collection} />
            {collection.installs ? (
              <span className="text-[11px] text-muted-foreground">
                {t("{count, plural, one {# workspace} other {# workspaces}}", {
                  count: collection.installs,
                })}
              </span>
            ) : null}
          </div>
        </div>
        {action}
      </div>

      <Card>
        <CardContent className="space-y-3 pt-4">
          <h2 className="text-sm font-semibold">{t("What it keeps")}</h2>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {collection.records.map((record) => (
              <li key={record.name} className="neu-well rounded-md p-3">
                <span className="block text-sm font-semibold">{record.name}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {record.description}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {collection.app ? (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <h2 className="text-sm font-semibold">
              {t("How {app} fills it", { app: collection.app })}
            </h2>
            {collection.map.length ? (
              <ul className="space-y-1.5">
                {collection.map.map((row) => (
                  <li
                    key={row.from}
                    className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 text-xs"
                  >
                    <span className="neu-surface rounded-md px-3 py-2 font-mono">{row.from}</span>
                    <span aria-hidden="true" className="text-primary rtl:rotate-180">
                      {"→"}
                    </span>
                    <span className="neu-surface rounded-md px-3 py-2">{row.to}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-[11px] text-muted-foreground">
              {t("New and changed items arrive on their own. Nothing is written back to {app}.", {
                app: collection.app,
              })}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {collection.policies.length ? (
        <Card>
          <CardContent className="space-y-2 pt-4">
            <h2 className="text-sm font-semibold">{t("Its policies")}</h2>
            <ul className="space-y-1.5">
              {collection.policies.map((policy) => (
                <li key={policy} className="neu-well rounded-md p-2 text-xs">
                  {policy}
                </li>
              ))}
            </ul>
            <p className="text-[11px] text-muted-foreground">
              {t("Every agent in a workspace that adds it follows these.")}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="space-y-2 pt-4">
          <h2 className="text-sm font-semibold">{t("What it needs")}</h2>
          {collection.app ? (
            <p className="text-xs">
              {t("Read access to your {app} account. You choose what it can see.", {
                app: collection.app,
              })}
            </p>
          ) : null}
          <p className="text-xs">
            {collection.support === "official"
              ? t("Made and reviewed by Braino.")
              : t("Made by {publisher} and reviewed by Braino before it was listed.", {
                  publisher: collection.publisher,
                })}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * How to publish a collection, with a preview of its page from the
 * publisher's collection.json. `preview` reads the text with the same parser
 * the catalog uses and returns the collection, or why it isn't valid.
 */
export function PublishCollection({
  preview,
  submitHref,
  guideHref,
}: {
  preview: (json: string) => CatalogCollection | string;
  submitHref: string;
  guideHref: string;
}) {
  const t = useT();
  const [json, setJson] = useState("");
  const result = json.trim() ? preview(json) : null;
  const steps = [
    {
      title: t("Describe the collection"),
      hint: t(
        "A collection.json with the records it keeps and the policies its agents follow. A collection people and agents write needs nothing else.",
      ),
    },
    {
      title: t("Map an app into it"),
      hint: t(
        "Optional: name the source extension that reads the app and which of its record types becomes which record.",
      ),
    },
    {
      title: t("Submit it for review"),
      hint: t(
        "Maintainers read the code, the permissions and the policies, try it in a test workspace, then sign it into the catalog.",
      ),
    },
  ];
  return (
    <section className="space-y-5">
      <ol className="grid gap-3 md:grid-cols-3">
        {steps.map((step, index) => (
          <li key={step.title}>
            <Card className="h-full">
              <CardContent className="flex h-full flex-col gap-2 p-4">
                <span className="neu-well flex size-6 items-center justify-center rounded-full font-mono text-xs">
                  {index + 1}
                </span>
                <h2 className="text-sm font-semibold">{step.title}</h2>
                <p className="text-[11px] text-muted-foreground">{step.hint}</p>
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
      <div className="grid gap-3 lg:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-sm font-semibold">{t("Preview your collection.json")}</span>
          <textarea
            value={json}
            onChange={(event) => setJson(event.currentTarget.value)}
            rows={18}
            spellCheck={false}
            className="w-full rounded-md px-3 py-2 font-mono text-[11px] leading-relaxed text-foreground outline-none focus:border-primary"
          />
          {typeof result === "string" ? (
            <span className="block text-xs text-destructive">{result}</span>
          ) : null}
        </label>
        {result && typeof result !== "string" ? (
          <CollectionPage collection={result} />
        ) : (
          <p className="neu-well flex items-center justify-center rounded-md p-6 text-xs text-muted-foreground">
            {t("Paste your collection.json to see the page workspaces will see.")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <a
          href={submitHref}
          className="neu-button bg-primary text-primary-foreground hover:opacity-90 rounded-md px-4 py-2 text-sm font-semibold no-underline"
        >
          {t("Submit it for review")}
        </a>
        <a href={guideHref} className="text-xs">
          {t("Read the publishing guide")}
        </a>
      </div>
    </section>
  );
}
