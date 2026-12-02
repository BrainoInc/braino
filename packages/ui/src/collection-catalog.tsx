import { type CollectionListing, parseCollectionListing } from "@braino/plugin-runtime";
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

/** What the page shows of a collection listing, with how the catalog supports it. */
export function catalogCollection(
  listing: Readonly<CollectionListing>,
  page: { support: CatalogCollection["support"]; installs?: number },
): CatalogCollection {
  return {
    id: listing.id,
    name: listing.name,
    description: listing.description,
    publisher: listing.publisher,
    support: page.support,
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
    return catalogCollection(parseCollectionListing(value), { support: "community" });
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

function SourceLine({ collection }: { collection: CatalogCollection }) {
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

function matches(collection: CatalogCollection, words: string): boolean {
  if (!words) return true;
  const text = [
    collection.name,
    collection.description,
    collection.app ?? "",
    collection.publisher,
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

type Kind = "all" | "app" | "written";

/** Search every collection a workspace can add, Braino's own and the marketplace's. */
export function CollectionCatalog({
  collections,
  hrefFor,
  initialQuery = "",
  LinkComponent = Anchor,
}: {
  collections: readonly CatalogCollection[];
  hrefFor: (collection: CatalogCollection) => string;
  initialQuery?: string;
  LinkComponent?: LinkComponent;
}) {
  const t = useT();
  const [query, setQuery] = useState(initialQuery);
  const [kind, setKind] = useState<Kind>("all");
  const shown = collections.filter(
    (collection) =>
      (kind === "all" || (kind === "app") === Boolean(collection.app)) &&
      matches(collection, query.trim()),
  );
  const kinds: [Kind, string][] = [
    ["all", t("All")],
    ["app", t("Fills from an app")],
    ["written", t("You write it")],
  ];
  return (
    <section className="space-y-4">
      <label className="neu-well flex items-center gap-2 rounded-lg px-3 py-2.5">
        <span className="sr-only">{t("Search collections")}</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder={t("An app you use, or what you want to keep track of")}
          className="flex-1 border-0 bg-transparent text-sm text-foreground shadow-none outline-none"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {kinds.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setKind(value)}
            aria-pressed={kind === value}
            className={classes(
              "rounded-full px-3 py-1 text-xs",
              kind === value ? "neu-pressed text-primary" : "neu-button",
            )}
          >
            {label}
          </button>
        ))}
        <span className="ms-auto text-[11px] text-muted-foreground">
          {t("{count, plural, one {# collection} other {# collections}}", { count: shown.length })}
        </span>
      </div>
      <Card>
        <CardContent className="py-2">
          {shown.length ? (
            <ul className="divide-y divide-border">
              {shown.map((collection) => (
                <li key={collection.id} className="flex items-center gap-3 py-3">
                  <CollectionLogo collection={collection} />
                  <LinkComponent
                    to={hrefFor(collection)}
                    className="min-w-0 flex-1 text-foreground no-underline hover:no-underline"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{collection.name}</span>
                      <SupportBadge support={collection.support} />
                    </span>
                    <span className="block text-xs text-foreground/80">
                      {collection.description}
                    </span>
                    <SourceLine collection={collection} />
                  </LinkComponent>
                  <LinkComponent
                    to={hrefFor(collection)}
                    className="neu-button rounded-md px-3 py-1.5 text-xs font-semibold no-underline"
                  >
                    {t("Add")}
                  </LinkComponent>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-6 text-center text-sm">
              {t("No collection matches “{query}” yet.", { query: query.trim() })}
            </p>
          )}
        </CardContent>
      </Card>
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
        "Optional: name the source plugin that reads the app and which of its record types becomes which record.",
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
