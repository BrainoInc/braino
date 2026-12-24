import { SOURCE_LOCALE, localeDirection, localeFromRequest } from "@braino/shared/i18n";
import { I18nProvider, useT } from "@braino/shared/i18n/react";
import { OAuthProviders, PageMain } from "@braino/ui";
import {
  Link,
  Links,
  Meta,
  Outlet,
  type RouterContextProvider,
  Scripts,
  ScrollRestoration,
  type ShouldRevalidateFunction,
  isRouteErrorResponse,
  useLoaderData,
  useLocation,
  useRouteError,
  useRouteLoaderData,
} from "react-router";
import { AgentSidebar } from "~/components/agent-sidebar";
import { SiteHeader } from "~/components/site-header";
import { enabledProviders } from "~/lib/integration-oauth.server";
import { pageAccess, pageAccessContext } from "~/lib/page-access.server";
import { securityHeaders } from "~/lib/security-headers.server";
import { themeFromCookies } from "~/lib/theme";
import { catalogs } from "~/locales/catalog";
import "./app.css";

type RootData = Awaited<ReturnType<typeof loader>>;

function connectionScreen(path: string) {
  return /^\/(onboarding|integrations|collections\/(connect|add\/[^/]+)|extensions\/installed|admin\/defaults\/email)\/?$/.test(
    path,
  );
}

export const shouldRevalidate: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}) =>
  defaultShouldRevalidate ||
  (!connectionScreen(currentUrl.pathname) && connectionScreen(nextUrl.pathname));

export async function loader({
  request,
  context,
}: { request: Request; context?: Readonly<RouterContextProvider> }) {
  const locale = localeFromRequest(request);
  const theme = themeFromCookies(request.headers.get("cookie"));
  await catalogs.load(locale);
  const access = context?.get(pageAccessContext) ?? (await pageAccess(request));
  return {
    locale,
    theme,
    ...access,
    oauth:
      access.isOwner && access.origin && connectionScreen(new URL(request.url).pathname)
        ? await enabledProviders(access.origin)
        : [],
  };
}

export function links() {
  return [{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }];
}

export function headers() {
  return securityHeaders;
}

export function Layout({ children }: { children: React.ReactNode }) {
  // The root loader's data is missing only when the root itself failed to load.
  const root = useRouteLoaderData("root") as RootData | undefined;
  const locale = root?.locale ?? SOURCE_LOCALE;
  return (
    <html lang={locale} dir={localeDirection(locale)} data-theme={root?.theme ?? "auto"}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body className="min-h-screen antialiased">
        <I18nProvider locale={locale} catalog={catalogs.of(locale)}>
          {children}
        </I18nProvider>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  const data = useLoaderData() as RootData;
  const t = useT();
  const failed = new URLSearchParams(useLocation().search).get("authorization") === "failed";
  const rail = Boolean(data.user && data.modelsReady && !data.onboarding);
  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <SiteHeader
        rail={rail}
        user={data.user}
        isOwner={data.isOwner}
        onboarding={data.onboarding}
        origin={data.origin}
        initialized={data.initialized}
        theme={data.theme}
      />
      <div className="braino-shell-body flex min-h-0 flex-1">
        {rail ? <AgentSidebar /> : null}
        <main className="braino-shell-main min-w-0 flex-1 overflow-y-auto">
          {failed ? (
            <p role="alert" className="mx-auto max-w-3xl px-5 pt-4 text-sm text-destructive">
              {t("The connection did not finish. Check your permissions and try again.")}
            </p>
          ) : null}
          <OAuthProviders value={data.oauth}>
            <Outlet />
          </OAuthProviders>
        </main>
      </div>
    </div>
  );
}

export function ErrorBoundary() {
  const t = useT();
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const message = isRouteErrorResponse(error)
    ? t(error.statusText)
    : error instanceof Error
      ? t(error.message)
      : t("Unexpected error");
  return (
    <PageMain className="space-y-4 py-10">
      <p className="font-mono text-xs text-muted-foreground">{"Braino"}</p>
      <div className="neu-surface rounded-lg bg-card p-5">
        <h1 className="text-2xl font-semibold text-destructive">{status}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        <Link
          className="neu-button mt-4 inline-flex rounded-md px-4 py-2 text-sm font-semibold"
          to="/"
        >
          {t("Return home")}
        </Link>
      </div>
    </PageMain>
  );
}
