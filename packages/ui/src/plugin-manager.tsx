import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { Card } from "./card.js";
import { classes } from "./classes.js";
import { type PluginBrand, PluginLogo } from "./plugin-logo.js";

export interface UiLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "aria-current"> {
  to: string;
  "aria-current"?: "page";
}

export interface PluginManagerItem {
  id: string;
  brand?: PluginBrand | undefined;
  name: string;
  description: string;
  attribution?: string | undefined;
  statistics?: ReactNode;
  iconUrl?: string | undefined;
  capability: string;
  /** Shown as a pill; leave it out when the plugin has nothing to report. */
  status?: string | undefined;
  href: string;
}

export interface PluginManagerGroup {
  title: string;
  plugins: PluginManagerItem[];
}

export interface PluginManagerProps {
  LinkComponent: ComponentType<UiLinkProps>;
  breadcrumb?: ReactNode;
  title: string;
  description: string;
  readiness?: ReactNode;
  viewsLabel: string;
  views: Array<{ label: string; href: string; current: boolean }>;
  groups: PluginManagerGroup[];
  emptyLabel: string;
}

/** Provider-neutral plugin catalogue; products supply data, links, and translated copy. */
export function PluginManager({
  LinkComponent,
  breadcrumb,
  title,
  description,
  readiness,
  viewsLabel,
  views,
  groups,
  emptyLabel,
}: PluginManagerProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        {breadcrumb}
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {readiness}
      <PluginViews LinkComponent={LinkComponent} views={views} viewsLabel={viewsLabel} />
      <PluginCatalog LinkComponent={LinkComponent} groups={groups} emptyLabel={emptyLabel} />
    </div>
  );
}

export function PluginViews({
  LinkComponent,
  viewsLabel,
  views,
}: Pick<PluginManagerProps, "LinkComponent" | "viewsLabel" | "views">) {
  return (
    <nav
      className="neu-well inline-flex max-w-full flex-wrap gap-1 rounded-lg bg-input p-1"
      aria-label={viewsLabel}
    >
      {views.map((view) => (
        <LinkComponent
          key={view.href}
          to={view.href}
          {...(view.current ? { "aria-current": "page" as const } : {})}
          className={classes(
            "rounded-md px-3.5 py-1.5 text-sm font-semibold",
            view.current
              ? "neu-button neu-small bg-background"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {view.label}
        </LinkComponent>
      ))}
    </nav>
  );
}

export function PluginCatalog({
  LinkComponent,
  groups,
  emptyLabel,
}: Pick<PluginManagerProps, "LinkComponent" | "groups" | "emptyLabel">) {
  const hasPlugins = groups.some((group) => group.plugins.length > 0);
  return hasPlugins ? (
    groups.map((group) =>
      group.plugins.length > 0 ? (
        <section key={group.title} className="space-y-3">
          {group.title && (
            <h2 className="flex items-baseline gap-2 text-lg font-semibold">
              {group.title}
              <span className="font-mono text-xs font-normal text-muted-foreground">
                {group.plugins.length}
              </span>
            </h2>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-4">
            {group.plugins.map((plugin) => (
              <Card key={plugin.id} className="neu-lift relative flex h-full flex-col gap-3 p-5">
                <div className="flex items-start justify-between gap-3">
                  <CatalogPluginLogo
                    brand={plugin.brand}
                    name={plugin.name}
                    iconUrl={plugin.iconUrl}
                  />
                  {plugin.status && (
                    <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {plugin.status}
                    </span>
                  )}
                </div>
                <div className="min-w-0 space-y-0.5">
                  <h3 className="text-base font-semibold leading-snug">
                    {/* The whole card follows this link. */}
                    <LinkComponent
                      to={plugin.href}
                      className="text-foreground after:absolute after:inset-0 after:rounded-lg focus-visible:shadow-none"
                    >
                      {plugin.name}
                    </LinkComponent>
                  </h3>
                  {plugin.attribution && (
                    <p className="font-mono text-xs text-muted-foreground">{plugin.attribution}</p>
                  )}
                </div>
                <p className="line-clamp-3 text-sm text-muted-foreground">{plugin.description}</p>
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
                  <span className="neu-well rounded-md px-2 py-0.5 font-mono text-[11px]">
                    {plugin.capability}
                  </span>
                  {plugin.statistics}
                  <span
                    aria-hidden="true"
                    className="ms-auto inline-block font-semibold text-primary rtl:-scale-x-100"
                  >
                    →
                  </span>
                </div>
              </Card>
            ))}
          </div>
        </section>
      ) : null,
    )
  ) : (
    <p className="neu-well rounded-lg px-5 py-8 text-center text-sm text-muted-foreground">
      {emptyLabel}
    </p>
  );
}

export function CatalogPluginLogo({
  brand,
  name,
  iconUrl,
  large = false,
}: {
  brand?: PluginBrand | undefined;
  name: string;
  iconUrl?: string | undefined;
  large?: boolean;
}) {
  const size = large ? "size-14" : "size-10";
  if (!brand && iconUrl)
    return (
      <img
        src={iconUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        className={classes(size, "shrink-0 rounded-xl object-contain shadow-sm")}
      />
    );
  return brand ? (
    <PluginLogo brand={brand} large={large} />
  ) : (
    <span
      aria-hidden="true"
      className={classes(
        size,
        "neu-well flex shrink-0 items-center justify-center rounded-xl font-mono",
        large ? "text-2xl" : "text-lg",
      )}
    >
      {Array.from(name)[0]}
    </span>
  );
}
