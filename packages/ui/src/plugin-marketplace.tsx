import type { ButtonHTMLAttributes } from "react";
function Button(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="submit"
      className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-muted"
      {...props}
    />
  );
}
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card.js";

interface Field {
  name: string;
  label: string;
  required: boolean;
}
interface Listing {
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
  grantKey?: string;
  installedNetwork?: readonly string[];
  settings: Field[];
  secrets: Field[];
  configuration: Readonly<Record<string, string>>;
  grants: string[];
}
export interface MarketplaceLabels {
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
}: {
  data: {
    catalogUnavailable: boolean;
    plugins: Listing[];
    collections: { id: string; handle: string }[];
  };
  labels: MarketplaceLabels;
  status?: "success" | "failure";
}) {
  return (
    <div className="space-y-5">
      {status && <output className="block">{l[status]}</output>}
      {data.catalogUnavailable && <output className="block">{l.unavailable}</output>}
      {!data.plugins.length && !data.catalogUnavailable && <p>{l.empty}</p>}
      {data.plugins.map((p) => {
        const id = <input type="hidden" name="installationId" value={p.installationId} />;
        const remaining = data.collections.filter((c) => !p.grants.includes(c.id));
        return (
          <Card key={p.id}>
            <CardHeader>
              <CardTitle>{p.name}</CardTitle>
              {p.description && <CardDescription>{p.description}</CardDescription>}
              {p.issuesUrl && (
                <a className="text-sm underline" href={p.issuesUrl}>
                  {l.issues}
                </a>
              )}
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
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
                <dd>{p.network.join(", ") || "—"}</dd>
                <dt>{l.capabilities}</dt>
                <dd>{p.capabilities.join(", ")}</dd>
              </dl>
              {p.releaseKey && (
                <form method="post" className="space-y-2">
                  <input type="hidden" name="pluginId" value={p.id} />
                  <input type="hidden" name="releaseKey" value={p.releaseKey} />
                  {p.expandedAccess && <p>{l.upgradeConsent}</p>}
                  <Button name="intent" value="install">
                    {p.version ? l.update : l.install}
                  </Button>
                </form>
              )}
              {p.installationId && (
                <>
                  {p.settings.length + p.secrets.length > 0 && (
                    <form method="post" className="grid gap-2">
                      {id}
                      {p.settings.map((f) => (
                        <label key={f.name}>
                          {f.label}
                          <input
                            className="block w-full rounded-md border p-2"
                            name={`config:${f.name}`}
                            defaultValue={p.configuration[f.name]}
                            required={f.required}
                          />
                        </label>
                      ))}
                      {p.secrets.map((f) => (
                        <label key={f.name}>
                          {f.label}
                          <input
                            className="block w-full rounded-md border p-2"
                            type="password"
                            autoComplete="new-password"
                            name={`secret:${f.name}`}
                          />
                        </label>
                      ))}
                      <div>
                        <Button name="intent" value="configure">
                          {l.save}
                        </Button>
                      </div>
                    </form>
                  )}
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
                      <span>{data.collections.find((c) => c.id === collectionId)?.handle}</span>
                      <Button name="intent" value="sync">
                        {l.sync}
                      </Button>
                      <Button name="intent" value="revoke">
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
                          className="rounded-md border p-2"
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
                      <Button name="intent" value="grant">
                        {l.grant}
                      </Button>
                    </form>
                  )}
                  <form method="post">
                    {id}
                    <Button name="intent" value="uninstall">
                      {l.uninstall}
                    </Button>
                  </form>
                </>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
