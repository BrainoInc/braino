import { useT } from "@braino/shared/i18n/react";
import { type ButtonHTMLAttributes, type ComponentType, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card.js";
import { classes } from "./classes.js";
import { BUILT_IN_PLUGIN_BRANDS, type LogoId } from "./plugin-logo.js";
import {
  CatalogPluginLogo,
  PluginCatalog,
  PluginViews,
  type UiLinkProps,
} from "./plugin-manager.js";
function Button({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      {...props}
      className={classes(
        "neu-button rounded-md px-4 py-2 text-sm font-semibold disabled:opacity-60",
        className,
      )}
    />
  );
}

function MarketplaceAnchor({ to, ...props }: UiLinkProps) {
  return <a href={to} {...props} />;
}

const marketplaceBrands = new Map<string, LogoId>([
  ...Object.entries(BUILT_IN_PLUGIN_BRANDS).map(([id, brand]) => [`braino.${id}`, brand] as const),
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
interface Listing {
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
  };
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
}: {
  data: {
    catalogUnavailable: boolean;
    plugins: Listing[];
    collections: { id: string; handle: string }[];
  };
  labels: MarketplaceLabels;
  status?: "success" | "failure";
  initialPlugin?: string;
  initialView?: MarketplaceView;
  LinkComponent?: ComponentType<UiLinkProps>;
  directoryOnly?: boolean;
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
  const [category, setCategory] = useState("");
  const [support, setSupport] = useState("");
  const [featured, setFeatured] = useState("");
  const supportLabels = {
    official: l.official ?? "Official",
    community: l.community ?? "Community",
    partner: l.partner ?? "Partner",
  };
  const installed = data.plugins.filter((p) => p.installationId);
  const available = view === "installed" ? installed : data.plugins;
  const selected = available.find((p) => p.id === selection);
  const categories = [...new Set(available.flatMap((p) => p.listing?.categories ?? []))].sort();
  const matches = available.filter(
    (p) =>
      (!category || p.listing?.categories.includes(category)) &&
      (!support || p.listing?.support === support) &&
      (!featured || p.listing?.featured.includes(featured)) &&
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
      label: l.publish ?? "Publish a plugin",
      href: catalogHref("publish"),
      current: view === "publish",
    },
  ];
  const groups = [
    { capability: "chat.complete", title: t("Chat"), label: t("Chat") },
    { capability: "source.pull", title: t("Connections"), label: t("Collections") },
  ].map((group) => ({
    title: group.title,
    plugins: matches
      .filter((p) => p.capabilities.includes(group.capability))
      .map((p) => ({
        id: p.id,
        brand: marketplaceBrands.get(p.id),
        iconUrl: p.listing?.iconUrl,
        name: p.name,
        description: p.description ?? "",
        statistics: <ListingStatistics listing={p} labels={l} />,
        attribution: [p.publisher, p.listing && supportLabels[p.listing.support]]
          .filter(Boolean)
          .join(" · "),
        capability: group.label,
        status: p.active ? t("Active") : p.installationId ? l.installed : t("Available"),
        actionLabel: p.installationId ? t("Manage") : t("View plugin"),
        href: catalogHref(view, p.id),
      })),
  }));
  return (
    <div className="space-y-6">
      <PluginViews LinkComponent={LinkComponent} viewsLabel={t("Plugin views")} views={views} />
      {status && (
        <output
          className={classes(
            "block rounded-md border p-3 text-sm",
            status === "failure" ? "border-destructive text-destructive" : "border-primary",
          )}
        >
          {l[status]}
        </output>
      )}
      {data.catalogUnavailable && (
        <output className="block text-sm text-muted-foreground">{l.unavailable}</output>
      )}
      {view === "publish" ? (
        <Card>
          <CardHeader>
            <CardTitle>{l.publish ?? "Publish a plugin"}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-3">
            <a
              className="neu-button rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
              href="https://github.com/BrainoInc/marketplace/issues/new?template=submit-plugin.yml"
            >
              {l.submit ?? "Submit a plugin"}
            </a>
            <a
              className="neu-button rounded-md px-4 py-2 text-sm font-semibold"
              href="https://github.com/BrainoInc/marketplace#publish-a-plugin"
            >
              {l.publishGuide ?? "Publishing guide"}
            </a>
            <a
              className="neu-button rounded-md px-4 py-2 text-sm font-semibold"
              href="https://github.com/BrainoInc/marketplace/issues?q=is%3Aissue%20in%3Atitle%20%22Plugin%20submission%22"
            >
              {l.submissions ?? "Review submissions"}
            </a>
          </CardContent>
        </Card>
      ) : selected ? (
        <MarketplaceListing
          key={selected.id}
          p={selected}
          collections={data.collections}
          labels={l}
          directoryOnly={directoryOnly}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="block min-w-0 flex-auto text-xs">
              <span className="mb-1 block font-semibold">{t("Search")}</span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full rounded-md px-3 py-2 text-sm"
              />
            </label>
            {[
              {
                name: l.category ?? "Category",
                value: category,
                change: setCategory,
                options: categories.map((c) => [c, c]),
              },
              {
                name: l.support ?? "Support",
                value: support,
                change: setSupport,
                options: Object.entries(supportLabels),
              },
              {
                name: l.featured ?? "Featured",
                value: featured,
                change: setFeatured,
                options: [
                  ["noteworthy", l.noteworthy ?? "New and noteworthy"],
                  ["popular", l.popular ?? "Popular"],
                ],
              },
            ].map((filter) => (
              <label key={filter.name} className="block max-w-full text-xs">
                <span className="mb-1 block font-semibold">{filter.name}</span>
                <select
                  className="max-w-full rounded-md px-3 py-2 text-sm"
                  value={filter.value}
                  onChange={(e) => filter.change(e.target.value)}
                >
                  <option value="">{l.all ?? "All"}</option>
                  {filter.options.map(([value, name]) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <PluginCatalog
            LinkComponent={LinkComponent}
            groups={groups}
            emptyLabel={
              view === "installed" && !installed.length
                ? t("No plugins are installed yet.")
                : l.empty
            }
          />
        </>
      )}
    </div>
  );
}

function ListingStatistics({
  listing,
  labels: l,
}: { listing: Listing; labels: MarketplaceLabels }) {
  const t = useT();
  const stats = listing.statistics;
  if (!stats)
    return (
      <p className="text-xs text-muted-foreground">
        {l.statisticsUnavailable ?? "Statistics unavailable"}
      </p>
    );
  const number = new Intl.NumberFormat(t.locale, { maximumFractionDigits: 1 });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span>
        {l.workspaceInstalls ?? "Workspace installs"}{" "}
        <strong>{number.format(stats.installs)}</strong>
      </span>
      {stats.average === null ? (
        <span>{l.noRatings ?? "No ratings yet"}</span>
      ) : (
        <span>
          <span aria-hidden="true">★ </span>
          {l.rating ?? "Rating"} {number.format(stats.average)}/5 · {l.ratings ?? "Ratings"}{" "}
          {number.format(stats.ratingCount)}
        </span>
      )}
      {stats.scope === "deployment" && (
        <span className="text-muted-foreground">{l.localTotals ?? "This deployment"}</span>
      )}
    </div>
  );
}

function MarketplaceListing({
  p,
  collections,
  labels: l,
  directoryOnly,
}: {
  p: Listing;
  collections: { id: string; handle: string }[];
  labels: MarketplaceLabels;
  directoryOnly: boolean;
}) {
  const t = useT();
  const chat = p.capabilities.includes("chat.complete");
  const id = (
    <>
      <input type="hidden" name="installationId" value={p.installationId} />
      <input type="hidden" name="pluginId" value={p.id} />
    </>
  );
  const remaining = collections.filter((c) => !p.grants.includes(c.id));
  return (
    <Card className="min-w-0">
      <CardHeader>
        <div className="flex items-center gap-3">
          <CatalogPluginLogo
            brand={marketplaceBrands.get(p.id)}
            name={p.name}
            iconUrl={p.listing?.iconUrl}
          />
          <CardTitle>{p.name}</CardTitle>
        </div>
        {p.description && <CardDescription>{p.description}</CardDescription>}
        <ListingStatistics listing={p} labels={l} />
        {p.listing && (
          <div className="flex flex-wrap gap-3 text-sm text-primary">
            <a href={p.listing.documentationUrl}>{l.docs ?? "Documentation"}</a>
            <a href={p.listing.sourceUrl}>{l.source ?? "Source repository"}</a>
          </div>
        )}
        {p.issuesUrl && (
          <a
            className="self-start text-sm font-semibold text-primary hover:underline"
            href={p.issuesUrl}
          >
            {l.issues}
          </a>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 break-words text-sm">
          {p.publisher && (
            <>
              <dt>{l.publisher}</dt>
              <dd>{p.publisher}</dd>
            </>
          )}
          {(!p.version || (p.availableVersion && p.availableVersion !== p.version)) && (
            <>
              <dt>{l.version}</dt>
              <dd>{p.availableVersion}</dd>
            </>
          )}
          {p.version && (
            <>
              <dt>{l.installed}</dt>
              <dd>{p.version}</dd>
            </>
          )}
          <dt>{l.destinations}</dt>
          <dd>{(p.installedNetwork ?? p.network).join(", ") || "—"}</dd>
          <dt>{l.capabilities}</dt>
          <dd>{p.capabilities.join(", ")}</dd>
        </dl>
        {p.listing && (
          <p className="text-sm">
            {[l[p.listing.support] ?? p.listing.support, ...p.listing.categories].join(" · ")}
          </p>
        )}
        {directoryOnly && (
          <a
            className="neu-button inline-flex rounded-md px-4 py-2 text-sm font-semibold"
            href={`/plugins/marketplace${catalogHref("discover", p.id)}`}
          >
            {l.review ?? "Review access"}
          </a>
        )}
        {chat && (
          <p className="text-sm">
            {l.chatAccess ??
              "Workspace chat sends messages and included context to this provider. No collection access is requested."}
          </p>
        )}
        {!directoryOnly && p.releaseKey && (
          <details>
            <summary className="neu-button w-fit cursor-pointer rounded-md px-4 py-2 text-sm font-semibold">
              {l.review ?? "Review access"}
            </summary>
            <form method="post" className="mt-4 space-y-3">
              <input type="hidden" name="pluginId" value={p.id} />
              <input type="hidden" name="releaseKey" value={p.releaseKey} />
              {p.expandedAccess && !chat && <p>{l.upgradeConsent}</p>}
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
                    className="mt-1 block w-full rounded-md px-3 py-2 font-mono text-sm"
                    name="config:model"
                    required
                    defaultValue={p.settings.find((f) => f.name === "model")?.defaultValue}
                  />
                </label>
              )}
              <Button className="bg-primary text-primary-foreground" name="intent" value="install">
                {p.version ? l.update : l.install}
              </Button>
            </form>
          </details>
        )}
        {!directoryOnly && p.installationId && (
          <>
            <form method="post" className="flex flex-wrap items-end gap-3">
              {id}
              <label className="block text-xs font-semibold">
                {l.workspaceRating ?? "Your workspace’s rating"}
                <select
                  name="rating"
                  required
                  defaultValue={p.workspaceRating ?? ""}
                  className="mt-1 block rounded-md px-3 py-2 text-sm"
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
              <Button name="intent" value="rate">
                {p.workspaceRating
                  ? (l.updateRating ?? "Update rating")
                  : (l.saveRating ?? "Save rating")}
              </Button>
            </form>
            {p.settings.length + p.secrets.length > 0 && (
              <form method="post" className="grid gap-2">
                {id}
                {p.settings.map((f) => (
                  <label key={f.name} className="block text-xs font-semibold">
                    {f.label}
                    <input
                      className="mt-1 block w-full rounded-md px-3 py-2 font-mono text-sm"
                      name={`config:${f.name}`}
                      defaultValue={p.configuration[f.name]}
                      required={f.required || (chat && f.name === "model")}
                    />
                  </label>
                ))}
                {p.secrets.map((f) => (
                  <label key={f.name} className="block text-xs font-semibold">
                    {f.label}
                    <input
                      className="mt-1 block w-full rounded-md px-3 py-2 font-mono text-sm"
                      type="password"
                      autoComplete="new-password"
                      name={`secret:${f.name}`}
                    />
                  </label>
                ))}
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
            )}
            {chat ? (
              <div className="space-y-2">
                {p.active && <p className="font-medium">{t("Active")}</p>}
                {p.verified && <p>{t("The plugin is installed and working.")}</p>}
                <form method="post">
                  {id}
                  <Button name="intent" value="verify">
                    {l.testConnection ?? "Test connection"}
                  </Button>
                </form>
                {p.verified && !p.active && (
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
                )}
              </div>
            ) : (
              <>
                <h3 className="font-medium">
                  {l.collections} ({p.grants.length})
                </h3>
                {p.grants.map((collectionId) => (
                  <form
                    method="post"
                    key={collectionId}
                    className="flex flex-wrap items-center gap-3"
                  >
                    {id}
                    <input type="hidden" name="collectionId" value={collectionId} />
                    <span>{collections.find((c) => c.id === collectionId)?.handle}</span>
                    <Button name="intent" value="sync">
                      {l.sync}
                    </Button>
                    <Button className="text-destructive" name="intent" value="revoke">
                      {l.revoke}
                    </Button>
                  </form>
                ))}
                {remaining.length > 0 && (
                  <form method="post" className="space-y-2">
                    {id}
                    <input type="hidden" name="grantKey" value={p.grantKey} />
                    <p className="text-sm">{l.consent}</p>
                    {p.releaseKey && (
                      <p className="text-sm">
                        {l.installed} {p.version} · {l.destinations} ·{" "}
                        {p.installedNetwork?.join(", ") || "—"}
                      </p>
                    )}
                    <label className="flex flex-wrap items-center gap-2">
                      <span>{l.collections}</span>
                      <select
                        className="rounded-md px-3 py-2 text-sm"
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
                  </form>
                )}
              </>
            )}
            <form method="post">
              {id}
              {p.active && (
                <p className="text-sm">
                  {t("Make another plugin active before removing this one.")}
                </p>
              )}
              <Button
                className="text-destructive"
                name="intent"
                value="uninstall"
                disabled={p.active}
              >
                {l.uninstall}
              </Button>
            </form>
          </>
        )}
      </CardContent>
    </Card>
  );
}
