import { useT } from "@braino/shared/i18n/react";
import {
  type ButtonHTMLAttributes,
  type ComponentType,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import { Card } from "./card.js";
import { classes } from "./classes.js";
import { CredentialHelp } from "./credential-help.js";
import { OAuthFields } from "./oauth-fields.js";
import { BUILT_IN_PLUGIN_BRANDS, type PluginBrand } from "./plugin-logo.js";
import {
  CatalogPluginLogo,
  PluginCatalog,
  PluginViews,
  type UiLinkProps,
} from "./plugin-manager.js";
function Button({
  className,
  small = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { small?: boolean }) {
  return (
    <button
      type="submit"
      {...props}
      className={classes(
        "neu-button rounded-md text-sm font-semibold disabled:opacity-60",
        small ? "neu-small px-3 py-1.5" : "px-4 py-2",
        className,
      )}
    />
  );
}

const primaryButton =
  "neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground";
const fieldLabel = "font-mono text-[11px] uppercase tracking-wider text-muted-foreground";
const chip = "neu-well rounded-md px-2 py-0.5 font-mono text-xs";
const field = "mt-1 block w-full rounded-md px-3 py-2 font-mono text-sm";

/** An arrow that follows the reading direction. */
function Arrow({ back = false }: { back?: boolean }) {
  return (
    <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
      {back ? "←" : "→"}
    </span>
  );
}

function supportNames(l: MarketplaceLabels) {
  return {
    official: l.official ?? "Official",
    community: l.community ?? "Community",
    partner: l.partner ?? "Partner",
  };
}

function MarketplaceAnchor({ to, ...props }: UiLinkProps) {
  return <a href={to} {...props} />;
}

const marketplaceBrands = new Map<string, PluginBrand>([
  ...Object.entries(BUILT_IN_PLUGIN_BRANDS).map(([id, brand]) => [`braino.${id}`, brand] as const),
  ["braino.fireflies", "fireflies"],
  ["braino.gemini-chat", "gemini"],
  ["braino.notion", "notion"],
]);
type MarketplaceView = "discover" | "installed" | "publish";

function catalogHref(view: MarketplaceView, plugin?: string) {
  const query = new URLSearchParams({ view });
  if (plugin) query.set("plugin", plugin);
  return `?${query}`;
}

interface Field {
  name: string;
  label: string;
  required: boolean;
  defaultValue?: string;
}
export interface MarketplacePlugin {
  statistics?: {
    scope: "deployment" | "marketplace";
    installs: number;
    average: number | null;
    ratingCount: number;
  } | null;
  workspaceRating?: number | null;
  listing?: {
    support: "official" | "community" | "partner";
    categories: string[];
    featured: string[];
    sourceUrl: string;
    documentationUrl: string;
    iconUrl?: string;
    about?: string;
    setup?: string[];
    screenshots?: { url: string; alt: string }[];
  };
  /** Ships with Braino, so there is no release to review: a workspace only sets it up. */
  builtIn?: boolean;
  /** Where a workspace manages the plugin, when that is not this marketplace. */
  workspacePath?: string;
  expandedAccess: boolean;
  id: string;
  name: string;
  description?: string;
  publisher?: string;
  issuesUrl?: string;
  version?: string;
  availableVersion?: string;
  releaseKey: string | null;
  network: readonly string[];
  capabilities: string[];
  installationId?: string;
  active?: boolean;
  verified?: boolean;
  grantKey?: string;
  installedNetwork?: readonly string[];
  releaseSecrets?: string[];
  settings: Field[];
  secrets: Field[];
  configuration: Readonly<Record<string, string>>;
  grants: string[];
}
export interface MarketplaceLabels {
  workspaceInstalls?: string;
  rating?: string;
  ratings?: string;
  noRatings?: string;
  localTotals?: string;
  statisticsUnavailable?: string;
  workspaceRating?: string;
  chooseRating?: string;
  saveRating?: string;
  updateRating?: string;
  category?: string;
  support?: string;
  featured?: string;
  all?: string;
  official?: string;
  community?: string;
  partner?: string;
  noteworthy?: string;
  popular?: string;
  submit?: string;
  docs?: string;
  source?: string;
  discover?: string;
  publish?: string;
  review?: string;
  testConnection?: string;
  chatAccess?: string;
  publishGuide?: string;
  submissions?: string;
  credentials?: string;
  about?: string;
  setup?: string;
  screenshots?: string;
  builtIn?: string;
  openInWorkspace?: string;
  chooseInDefaults?: string;
  searchPlugins?: string;
  filters?: string;
  clearFilters?: string;
  publishIntro?: string;
  publishGuideHint?: string;
  submitHint?: string;
  submissionsHint?: string;
  unavailable: string;
  install: string;
  update: string;
  uninstall: string;
  save: string;
  collections: string;
  choose: string;
  consent: string;
  grant: string;
  revoke: string;
  sync: string;
  destinations: string;
  capabilities: string;
  installed: string;
  upgradeConsent: string;
  empty: string;
  publisher: string;
  issues: string;
  version: string;
  success: string;
  failure: string;
}
export function PluginMarketplace({
  data,
  labels: l,
  status,
  initialPlugin,
  initialView,
  LinkComponent = MarketplaceAnchor,
  directoryOnly = false,
  directoryAction,
  defaultsPath,
  hideViews = false,
  backLink,
}: {
  data: {
    catalogUnavailable: boolean;
    plugins: MarketplacePlugin[];
    collections: { id: string; handle: string }[];
  };
  labels: MarketplaceLabels;
  status?: "success" | "failure";
  initialPlugin?: string;
  initialView?: MarketplaceView;
  LinkComponent?: ComponentType<UiLinkProps>;
  directoryOnly?: boolean;
  /** Replaces a directory plugin's link into a workspace, for a host that knows which one. */
  directoryAction?: (plugin: MarketplacePlugin) => ReactNode;
  /**
   * Where the workspace chooses the provider it uses, for a host that keeps
   * that choice in its settings. A working model plugin then links there
   * instead of offering to make itself active.
   */
  defaultsPath?: (plugin: MarketplacePlugin) => string;
  /**
   * Shows one view alone, without the Discover, Installed and Publish tabs: an
   * instance's installed extensions, or the one it is about to install.
   */
  hideViews?: boolean;
  /** Where an extension's page leads back to, when not to the list it was opened from. */
  backLink?: { to: string; label: string };
}) {
  const t = useT();
  // Standalone consumers can use ordinary links. Router hosts provide the same
  // query state during SSR and on subsequent navigations.
  const [browserQuery, setBrowserQuery] = useState<URLSearchParams>();
  useEffect(() => {
    if (initialView === undefined) setBrowserQuery(new URLSearchParams(window.location.search));
  }, [initialView]);
  const locationView = initialView ?? browserQuery?.get("view");
  const view =
    locationView === "installed" || locationView === "publish" ? locationView : "discover";
  const selection = initialPlugin ?? browserQuery?.get("plugin");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Record<string, readonly string[]>>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const supportLabels = supportNames(l);
  const capabilityLabels = new Map([
    ["chat.complete", t("Chat")],
    ["source.pull", t("Collections")],
    ["embedding.embed", t("Embeddings")],
    ["team_chat.connect", t("Team chat")],
    ["email.send", t("Email delivery")],
  ]);
  const builtInLabel = l.builtIn ?? "Built in";
  const installed = data.plugins.filter((p) => p.installationId);
  const available = view === "installed" ? installed : data.plugins;
  const selected = available.find((p) => p.id === selection);
  const categories = [...new Set(available.flatMap((p) => p.listing?.categories ?? []))].sort();
  // Mattermost's model: tick any number of boxes; a plugin matches a group when it
  // carries one of the ticked values, and must match every group that has a tick.
  const filterGroups = [
    {
      name: "featured",
      title: l.featured ?? "Featured",
      options: [
        ["noteworthy", l.noteworthy ?? "New and noteworthy"],
        ["popular", l.popular ?? "Popular"],
      ],
      values: (p: MarketplacePlugin) => p.listing?.featured ?? [],
    },
    {
      name: "category",
      title: l.category ?? "Category",
      options: categories.map((c) => [c, c]),
      values: (p: MarketplacePlugin) => p.listing?.categories ?? [],
    },
    {
      name: "support",
      title: l.support ?? "Support",
      options: Object.entries(supportLabels),
      values: (p: MarketplacePlugin) => (p.listing ? [p.listing.support] : []),
    },
  ]
    .map((group) => ({
      ...group,
      options: group.options
        .map(([value = "", name = ""]) => ({
          value,
          name,
          count: available.filter((p) => group.values(p).includes(value)).length,
          checked: chosen[group.name]?.includes(value) ?? false,
        }))
        .filter((option) => option.count > 0 || option.checked),
    }))
    .filter((group) => group.options.length > 0);
  const chosenCount = filterGroups.flatMap((g) => g.options.filter((o) => o.checked)).length;
  const toggle = (group: string, value: string) =>
    setChosen((current) => {
      const values = current[group] ?? [];
      return {
        ...current,
        [group]: values.includes(value) ? values.filter((v) => v !== value) : [...values, value],
      };
    });
  const matches = available.filter(
    (p) =>
      p.capabilities.some((c) => capabilityLabels.has(c)) &&
      filterGroups.every((group) => {
        const ticked = group.options.filter((o) => o.checked);
        return !ticked.length || ticked.some((o) => group.values(p).includes(o.value));
      }) &&
      [
        p.name,
        p.id,
        p.publisher,
        p.description,
        ...p.capabilities,
        ...(p.listing?.categories ?? []),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const views = [
    {
      label: l.discover ?? "Discover",
      href: catalogHref("discover"),
      current: view === "discover",
    },
    ...(directoryOnly
      ? []
      : [
          {
            label: `${l.installed} (${installed.length})`,
            href: catalogHref("installed"),
            current: view === "installed",
          },
        ]),
    {
      label: l.publish ?? "Publish an extension",
      href: catalogHref("publish"),
      current: view === "publish",
    },
  ];
  const browsing = view !== "publish" && !selected;
  const searchLabel = l.searchPlugins ?? "Search extensions";
  const groups = [
    {
      title: "",
      plugins: matches.map((p) => ({
        id: p.id,
        brand: marketplaceBrands.get(p.id),
        iconUrl: p.listing?.iconUrl,
        name: p.name,
        description: p.description ?? "",
        statistics: p.statistics ? <ListingStatistics compact listing={p} labels={l} /> : undefined,
        attribution: [p.publisher, p.listing && supportLabels[p.listing.support]]
          .filter(Boolean)
          .join(" · "),
        capability: p.capabilities.map((c) => capabilityLabels.get(c) ?? c).join(" · "),
        status: p.active
          ? t("Active")
          : p.installationId
            ? l.installed
            : p.builtIn
              ? builtInLabel
              : undefined,
        href: catalogHref(view, p.id),
      })),
    },
  ];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!hideViews && (
          <PluginViews
            LinkComponent={LinkComponent}
            viewsLabel={t("Extension views")}
            views={views}
          />
        )}
        {browsing && (
          <label className="relative block w-full sm:w-72">
            <span className="sr-only">{searchLabel}</span>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchLabel}
              className="w-full rounded-md py-2 pe-3 ps-9 text-sm placeholder:text-muted-foreground"
            />
          </label>
        )}
      </div>
      {status && (
        <output
          className={classes(
            "neu-well block rounded-md px-4 py-3 text-sm",
            status === "failure" ? "text-destructive" : "text-primary",
          )}
        >
          {l[status]}
        </output>
      )}
      {data.catalogUnavailable && (
        <output className="neu-well block rounded-md px-4 py-3 text-sm text-muted-foreground">
          {l.unavailable}
        </output>
      )}
      {view === "publish" ? (
        <PublishGuide labels={l} />
      ) : selected ? (
        <MarketplaceListing
          key={selected.id}
          p={selected}
          collections={data.collections}
          labels={l}
          directoryOnly={directoryOnly}
          directoryAction={directoryAction}
          defaultsPath={defaultsPath}
          back={
            <LinkComponent
              to={backLink?.to ?? catalogHref(view)}
              className="inline-flex items-center gap-1.5 font-mono text-xs"
            >
              <Arrow back />
              {backLink?.label ?? (view === "installed" ? l.installed : (l.discover ?? "Discover"))}
            </LinkComponent>
          }
        />
      ) : (
        <div
          className={classes(
            "grid gap-6 lg:items-start",
            filterGroups.length > 0 && "lg:grid-cols-[13rem_minmax(0,1fr)]",
          )}
        >
          {filterGroups.length > 0 && (
            <aside className="space-y-4 lg:sticky lg:top-6">
              <button
                type="button"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((open) => !open)}
                className="neu-button neu-small rounded-md px-3 py-1.5 text-sm font-semibold lg:hidden"
              >
                {l.filters ?? "Filters"}
                {chosenCount > 0 && <span className="ms-2 font-mono text-xs">{chosenCount}</span>}
              </button>
              <div className={classes("space-y-5 lg:block", !filtersOpen && "hidden")}>
                {filterGroups.map((group) => (
                  <fieldset key={group.name} className="space-y-0.5">
                    <legend className={classes(fieldLabel, "mb-1.5")}>{group.title}</legend>
                    {group.options.map((option) => (
                      <label
                        key={option.value}
                        className="-mx-2 flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-sm hover:bg-muted"
                      >
                        <input
                          type="checkbox"
                          className="peer sr-only"
                          checked={option.checked}
                          onChange={() => toggle(group.name, option.value)}
                        />
                        <span
                          aria-hidden="true"
                          className="neu-well flex size-4 shrink-0 items-center justify-center rounded-sm bg-input text-transparent peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
                        >
                          <svg
                            aria-hidden="true"
                            viewBox="0 0 12 12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="size-3"
                          >
                            <path d="M2.5 6.5 5 9l4.5-5.5" />
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1 leading-snug">{option.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">
                          {option.count}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ))}
                {chosenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setChosen({})}
                    className="font-mono text-xs hover:underline"
                  >
                    {l.clearFilters ?? "Clear filters"}
                  </button>
                )}
              </div>
            </aside>
          )}
          <div className="min-w-0 space-y-6">
            <PluginCatalog
              LinkComponent={LinkComponent}
              groups={groups}
              emptyLabel={
                view === "installed" && !installed.length
                  ? t("No extensions are installed yet.")
                  : l.empty
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}

function PublishGuide({ labels: l }: { labels: MarketplaceLabels }) {
  const steps = [
    {
      title: l.publishGuide ?? "Publishing guide",
      hint:
        l.publishGuideHint ??
        "Learn the extension capabilities, the manifest and what a release needs.",
      href: "https://github.com/BrainoInc/marketplace#publish-a-plugin",
    },
    {
      title: l.submit ?? "Submit an extension",
      hint: l.submitHint ?? "Open a submission with your manifest, release and listing.",
      href: "https://github.com/BrainoInc/marketplace/issues/new?template=submit-plugin.yml",
    },
    {
      title: l.submissions ?? "Review submissions",
      hint: l.submissionsHint ?? "Follow the extensions that maintainers are reviewing now.",
      href: "https://github.com/BrainoInc/marketplace/issues?q=is%3Aissue%20in%3Atitle%20%22Plugin%20submission%22",
    },
  ];
  return (
    <section className="space-y-5">
      <div className="max-w-2xl space-y-2">
        <h2 className="text-xl font-semibold">{l.publish ?? "Publish an extension"}</h2>
        <p className="text-sm text-muted-foreground">
          {l.publishIntro ??
            "Extensions are WebAssembly components that maintainers review and sign before any workspace can install them."}
        </p>
      </div>
      <ol className="grid gap-4 md:grid-cols-3">
        {steps.map((step, index) => (
          <li key={step.href}>
            <Card className="neu-lift relative flex h-full flex-col gap-2 p-5">
              <span
                aria-hidden="true"
                className="neu-well flex size-7 items-center justify-center rounded-full font-mono text-xs"
              >
                {index + 1}
              </span>
              <h3 className="font-semibold">
                <a
                  href={step.href}
                  className="text-foreground after:absolute after:inset-0 after:rounded-lg focus-visible:shadow-none"
                >
                  {step.title}
                </a>
              </h3>
              <p className="text-sm text-muted-foreground">{step.hint}</p>
              <span aria-hidden="true" className="mt-auto pt-2 text-sm font-semibold text-primary">
                ↗
              </span>
            </Card>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Installs or ratings worth showing: a plugin nobody has tried yet has none. */
function hasFigures(stats: NonNullable<MarketplacePlugin["statistics"]>) {
  return stats.installs > 0 || stats.average !== null;
}

function ListingStatistics({
  listing,
  labels: l,
  compact = false,
}: { listing: MarketplacePlugin; labels: MarketplaceLabels; compact?: boolean }) {
  const t = useT();
  const stats = listing.statistics;
  if (!stats)
    return (
      <p className="text-xs text-muted-foreground">
        {l.statisticsUnavailable ?? "Statistics unavailable"}
      </p>
    );
  if (!hasFigures(stats)) return null;
  const number = new Intl.NumberFormat(t.locale, { maximumFractionDigits: 1 });
  const installsLabel = l.workspaceInstalls ?? "Workspace installs";
  const ratingLabel = l.rating ?? "Rating";
  // On a card the figures stand alone; their names are read out, not shown.
  if (compact)
    return (
      <span className="flex items-center gap-2.5 font-mono text-xs text-muted-foreground">
        {stats.average !== null && (
          <span>
            <span aria-hidden="true">★ </span>
            <span className="sr-only">{ratingLabel} </span>
            {number.format(stats.average)}
          </span>
        )}
        <span>
          <span aria-hidden="true">↓ </span>
          <span className="sr-only">{installsLabel} </span>
          {new Intl.NumberFormat(t.locale, {
            notation: "compact",
            maximumFractionDigits: 1,
          }).format(stats.installs)}
        </span>
      </span>
    );
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3">
        <div className="neu-well rounded-md px-3 py-2.5">
          <dt className={fieldLabel}>{installsLabel}</dt>
          <dd className="text-xl font-semibold">{number.format(stats.installs)}</dd>
        </div>
        <div className="neu-well rounded-md px-3 py-2.5">
          <dt className={fieldLabel}>{ratingLabel}</dt>
          {stats.average === null ? (
            <dd className="pt-1 text-xs text-muted-foreground">
              {l.noRatings ?? "No ratings yet"}
            </dd>
          ) : (
            <dd>
              <span className="text-xl font-semibold">
                <span aria-hidden="true" className="text-primary">
                  ★{" "}
                </span>
                {number.format(stats.average)}/5
              </span>
              <span className="block font-mono text-[11px] text-muted-foreground">
                {l.ratings ?? "Ratings"} {number.format(stats.ratingCount)}
              </span>
            </dd>
          )}
        </div>
      </dl>
      {stats.scope === "deployment" && (
        <p className="text-xs text-muted-foreground">{l.localTotals ?? "This deployment"}</p>
      )}
    </div>
  );
}

function MarketplaceListing({
  p,
  collections,
  labels: l,
  directoryOnly,
  directoryAction,
  defaultsPath,
  back,
}: {
  p: MarketplacePlugin;
  collections: { id: string; handle: string }[];
  labels: MarketplaceLabels;
  directoryOnly: boolean;
  directoryAction: ((plugin: MarketplacePlugin) => ReactNode) | undefined;
  defaultsPath: ((plugin: MarketplacePlugin) => string) | undefined;
  back: ReactNode;
}) {
  const t = useT();
  const [provider, setProvider] = useState(p.configuration.provider ?? "");
  const chat = p.capabilities.includes("chat.complete");
  const id = (
    <>
      <input type="hidden" name="installationId" value={p.installationId} />
      <input type="hidden" name="pluginId" value={p.id} />
    </>
  );
  const remaining = collections.filter((c) => !p.grants.includes(c.id));
  // The sidebar's first card holds the plugin's figures (or that they could not be
  // read) and, for a workspace that installed it, its own rating.
  const figures = !p.statistics || hasFigures(p.statistics);
  const rates = !directoryOnly && Boolean(p.installationId);
  const credentials = p.releaseSecrets ?? p.secrets.map((f) => f.label);
  const access: Array<[string, readonly string[]]> = [
    [l.destinations, p.installedNetwork ?? p.network],
    [l.capabilities, p.capabilities],
    ...(credentials.length
      ? [[l.credentials ?? "Credentials", credentials] satisfies [string, readonly string[]]]
      : []),
  ];
  const facts: Array<[string, ReactNode]> = [];
  if (p.publisher) facts.push([l.publisher, p.publisher]);
  if (p.availableVersion && p.availableVersion !== p.version)
    facts.push([l.version, p.availableVersion]);
  if (p.version) facts.push([l.installed, p.version]);
  if (p.listing) {
    facts.push([l.support ?? "Support", supportNames(l)[p.listing.support]]);
    if (p.listing.categories.length)
      facts.push([l.category ?? "Category", p.listing.categories.join(", ")]);
  }
  const links = [
    ...(p.listing && !p.builtIn ? [[l.docs ?? "Documentation", p.listing.documentationUrl]] : []),
    ...(p.listing ? [[l.source ?? "Source repository", p.listing.sourceUrl]] : []),
    ...(p.issuesUrl ? [[l.issues, p.issuesUrl]] : []),
  ];
  return (
    <article className="space-y-5">
      {back}
      <Card className="flex flex-wrap items-start gap-x-5 gap-y-4 p-6">
        <CatalogPluginLogo
          large
          brand={marketplaceBrands.get(p.id)}
          name={p.name}
          iconUrl={p.listing?.iconUrl}
        />
        <div className="min-w-0 flex-1 basis-64 space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight">{p.name}</h2>
          <p className="font-mono text-xs text-muted-foreground">
            {[
              p.publisher,
              p.listing && supportNames(l)[p.listing.support],
              p.active ? t("Active") : p.installationId ? l.installed : undefined,
              p.builtIn && (l.builtIn ?? "Built in"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {p.description && (
            <p className="max-w-prose text-sm text-muted-foreground">{p.description}</p>
          )}
          {p.listing && p.listing.categories.length > 0 && (
            <ul className="flex flex-wrap gap-1.5 pt-1">
              {p.listing.categories.map((category) => (
                <li key={category} className={chip}>
                  {category}
                </li>
              ))}
            </ul>
          )}
        </div>
        {directoryOnly &&
          (directoryAction ? (
            directoryAction(p)
          ) : (
            <a
              className={classes(primaryButton, "inline-flex items-center gap-2")}
              href={p.workspacePath ?? `/extensions/marketplace${catalogHref("discover", p.id)}`}
            >
              {p.builtIn
                ? (l.openInWorkspace ?? "Open in workspace")
                : (l.review ?? "Review access")}
              <Arrow />
            </a>
          ))}
      </Card>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start">
        <div className="min-w-0 space-y-5">
          {p.listing?.about && (
            <Card className="space-y-3 p-5">
              <h3 className={fieldLabel}>{l.about ?? "About"}</h3>
              <div className="max-w-prose space-y-3 text-sm leading-relaxed">
                {p.listing.about.split(/\n\s*\n/).map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
            </Card>
          )}
          {p.listing?.screenshots && p.listing.screenshots.length > 0 && (
            <ul
              aria-label={l.screenshots ?? "Screenshots"}
              className="flex snap-x gap-4 overflow-x-auto pb-2"
            >
              {p.listing.screenshots.map((shot) => (
                <li key={shot.url} className="shrink-0 snap-start">
                  <img
                    src={shot.url}
                    alt={shot.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="neu-surface h-56 w-auto max-w-full rounded-lg object-cover"
                  />
                </li>
              ))}
            </ul>
          )}
          {p.listing?.setup && p.listing.setup.length > 0 && (
            <Card className="space-y-3 p-5">
              <h3 className={fieldLabel}>{l.setup ?? "Setup"}</h3>
              <ol className="space-y-3">
                {p.listing.setup.map((step, index) => (
                  <li key={step} className="flex gap-3 text-sm leading-relaxed">
                    <span
                      aria-hidden="true"
                      className="neu-well flex size-6 shrink-0 items-center justify-center rounded-full font-mono text-xs"
                    >
                      {index + 1}
                    </span>
                    <p className="min-w-0">{step}</p>
                  </li>
                ))}
              </ol>
            </Card>
          )}
          {!p.builtIn && (
            <Card className="space-y-4 p-5">
              <dl className="divide-y divide-border">
                {access.map(([name, values]) => (
                  <div
                    key={name}
                    className="grid gap-x-4 gap-y-1.5 py-3 first:pt-0 last:pb-0 sm:grid-cols-[10rem_minmax(0,1fr)]"
                  >
                    <dt className={classes(fieldLabel, "pt-0.5")}>{name}</dt>
                    <dd className="flex flex-wrap gap-1.5 break-all">
                      {values.length
                        ? values.map((value) => (
                            <span key={value} className={chip}>
                              {value}
                            </span>
                          ))
                        : "—"}
                    </dd>
                  </div>
                ))}
              </dl>
              {chat && (
                <p className="border-t border-border pt-4 text-sm text-muted-foreground">
                  {l.chatAccess ??
                    "Workspace chat sends messages and included context to this provider. No collection access is requested."}
                </p>
              )}
              {!directoryOnly && p.releaseKey && (
                <details className="border-t border-border pt-4">
                  <summary className={classes(primaryButton, "w-fit cursor-pointer list-none")}>
                    {l.review ?? "Review access"}
                  </summary>
                  <form method="post" className="mt-4 space-y-3">
                    <input type="hidden" name="pluginId" value={p.id} />
                    <input type="hidden" name="releaseKey" value={p.releaseKey} />
                    {p.expandedAccess && !chat && <p className="text-sm">{l.upgradeConsent}</p>}
                    <p className="break-words text-sm">
                      {l.destinations} · {p.network.join(", ") || "—"}
                    </p>
                    {(p.releaseSecrets?.length || p.secrets.length) > 0 && (
                      <p className="text-sm">
                        {(p.releaseSecrets ?? p.secrets.map((f) => f.label)).join(", ")}
                      </p>
                    )}
                    {chat && !p.installationId && (
                      <label className="block text-xs font-semibold">
                        {t("Chat model")}
                        <input
                          className={field}
                          name="config:model"
                          required
                          defaultValue={p.settings.find((f) => f.name === "model")?.defaultValue}
                        />
                      </label>
                    )}
                    <Button
                      className="bg-primary text-primary-foreground"
                      name="intent"
                      value="install"
                    >
                      {p.version ? l.update : l.install}
                    </Button>
                  </form>
                </details>
              )}
            </Card>
          )}
          {!directoryOnly && p.installationId && (
            <>
              {p.settings.length + p.secrets.length > 0 && (
                <Card className="p-5">
                  <form method="post" className="grid gap-3">
                    {id}
                    {p.settings.map((f) => (
                      <label key={f.name} className="block text-xs font-semibold">
                        {f.label}
                        <input
                          className={field}
                          name={`config:${f.name}`}
                          defaultValue={p.configuration[f.name]}
                          onChange={
                            f.name === "provider"
                              ? (e) => setProvider(e.currentTarget.value)
                              : undefined
                          }
                          required={f.required || (chat && f.name === "model")}
                        />
                      </label>
                    ))}
                    {p.secrets.length > 0 ? (
                      <OAuthFields id={p.id} modelProvider={provider}>
                        {" "}
                        {p.secrets.map((f) => (
                          <label key={f.name} className="block text-xs font-semibold">
                            {f.label}
                            <input
                              className={field}
                              type="password"
                              autoComplete="new-password"
                              name={`secret:${f.name}`}
                            />
                          </label>
                        ))}
                        <CredentialHelp provider={p.id} />
                      </OAuthFields>
                    ) : null}
                    <div>
                      <Button
                        className="bg-primary text-primary-foreground"
                        name="intent"
                        value="configure"
                      >
                        {l.save}
                      </Button>
                    </div>
                  </form>
                </Card>
              )}
              {chat ? (
                <Card className="flex flex-wrap items-center gap-3 p-5">
                  <div className="min-w-0 flex-1 basis-48 space-y-1 text-sm">
                    {p.active && <p className="font-semibold">{t("Active")}</p>}
                    {p.verified && (
                      <p className="text-muted-foreground">
                        {t("The extension is installed and working.")}
                      </p>
                    )}
                  </div>
                  <form method="post">
                    {id}
                    <Button name="intent" value="verify">
                      {l.testConnection ?? "Test connection"}
                    </Button>
                  </form>
                  {p.verified &&
                    !p.active &&
                    (defaultsPath ? (
                      <a href={defaultsPath(p)} className={classes(primaryButton, "inline-block")}>
                        {l.chooseInDefaults ?? "Choose in Defaults"}
                      </a>
                    ) : (
                      <form method="post">
                        {id}
                        <Button
                          className="bg-primary text-primary-foreground"
                          name="intent"
                          value="activate"
                        >
                          {t("Make active")}
                        </Button>
                      </form>
                    ))}
                </Card>
              ) : (
                <Card className="space-y-4 p-5">
                  <h3 className="flex items-baseline gap-2 font-semibold">
                    {l.collections}
                    <span className="font-mono text-xs font-normal text-muted-foreground">
                      ({p.grants.length})
                    </span>
                  </h3>
                  {p.grants.length > 0 && (
                    <ul className="space-y-2">
                      {p.grants.map((collectionId) => (
                        <li key={collectionId}>
                          <form
                            method="post"
                            className="neu-well flex flex-wrap items-center gap-3 rounded-md px-3 py-2"
                          >
                            {id}
                            <input type="hidden" name="collectionId" value={collectionId} />
                            <span className="min-w-0 flex-1 truncate font-mono text-sm">
                              {collections.find((c) => c.id === collectionId)?.handle}
                            </span>
                            <Button small name="intent" value="sync">
                              {l.sync}
                            </Button>
                            <Button small className="text-destructive" name="intent" value="revoke">
                              {l.revoke}
                            </Button>
                          </form>
                        </li>
                      ))}
                    </ul>
                  )}
                  {remaining.length > 0 && (
                    <form
                      method="post"
                      className={classes(
                        "space-y-3",
                        p.grants.length > 0 && "border-t border-border pt-4",
                      )}
                    >
                      {id}
                      <input type="hidden" name="grantKey" value={p.grantKey} />
                      <p className="text-sm text-muted-foreground">{l.consent}</p>
                      {p.releaseKey && (
                        <p className="text-sm">
                          {l.installed} {p.version} · {l.destinations} ·{" "}
                          {p.installedNetwork?.join(", ") || "—"}
                        </p>
                      )}
                      <div className="flex flex-wrap items-end gap-3">
                        <label className="block min-w-0 flex-1 basis-48 text-xs font-semibold">
                          {l.collections}
                          <select
                            className="mt-1 block w-full rounded-md px-3 py-2 text-sm"
                            name="collectionId"
                            required
                            defaultValue=""
                          >
                            <option value="" disabled>
                              {l.choose}
                            </option>
                            {remaining.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.handle}
                              </option>
                            ))}
                          </select>
                        </label>
                        <Button
                          className="bg-primary text-primary-foreground"
                          name="intent"
                          value="grant"
                        >
                          {l.grant}
                        </Button>
                      </div>
                    </form>
                  )}
                </Card>
              )}
              <form method="post" className="flex flex-wrap items-center gap-3">
                {id}
                <Button
                  className="text-destructive"
                  name="intent"
                  value="uninstall"
                  disabled={p.active}
                >
                  {l.uninstall}
                </Button>
                {p.active && (
                  <p className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
                    {t("Make another extension active before removing this one.")}
                  </p>
                )}
              </form>
            </>
          )}
        </div>
        <aside className="space-y-5">
          {!p.builtIn && (figures || rates) && (
            <Card className="space-y-4 p-5">
              <ListingStatistics listing={p} labels={l} />
              {rates && (
                <form
                  method="post"
                  className={classes("grid gap-3", figures && "border-t border-border pt-4")}
                >
                  {id}
                  <label className="block text-xs font-semibold">
                    {l.workspaceRating ?? "Your workspace’s rating"}
                    <select
                      name="rating"
                      required
                      defaultValue={p.workspaceRating ?? ""}
                      className="mt-1 block w-full rounded-md px-3 py-2 text-sm"
                    >
                      <option value="" disabled>
                        {l.chooseRating ?? "Choose a rating"}
                      </option>
                      {[1, 2, 3, 4, 5].map((stars) => (
                        <option value={stars} key={stars}>
                          {stars} / 5
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button small className="justify-self-start" name="intent" value="rate">
                    {p.workspaceRating
                      ? (l.updateRating ?? "Update rating")
                      : (l.saveRating ?? "Save rating")}
                  </Button>
                </form>
              )}
            </Card>
          )}
          <Card className="p-5">
            <dl className="space-y-2.5 text-sm">
              {facts.map(([name, value]) => (
                <div key={name} className="flex items-baseline justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">{name}</dt>
                  <dd className="min-w-0 break-words text-end font-mono text-xs">{value}</dd>
                </div>
              ))}
            </dl>
            {links.length > 0 && (
              <ul className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
                {links.map(([name, href]) => (
                  <li key={name}>
                    <a href={href} className="inline-flex items-center gap-1.5 hover:underline">
                      {name}
                      <span aria-hidden="true">↗</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>
    </article>
  );
}
