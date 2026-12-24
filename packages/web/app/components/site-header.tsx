import { useT } from "@braino/shared/i18n/react";
import { AppHeader, BrainoMark } from "@braino/ui";
import { Form, NavLink, useLocation } from "react-router";
import { LanguageMenu } from "~/components/language-menu";
import { ThemeMenu } from "~/components/theme-menu";
import { VersionPill } from "~/components/version-pill";
import { cn } from "~/lib/cn";
import type { CurrentUser } from "~/lib/current-user.server";
import { marketplaceUrl } from "~/lib/marketplace";
import { profilePath } from "~/lib/person-name";
import type { Theme } from "~/lib/theme";

interface SiteHeaderProps {
  user?: CurrentUser | null;
  isOwner?: boolean;
  onboarding?: boolean;
  /** This instance's public address, for the marketplace to send installs back to. */
  origin?: string | undefined;
  initialized?: boolean;
  theme?: Theme;
  /** Whether the agent rail sits beside the page, which moves the page over. */
  rail?: boolean;
}

const navButtonClass =
  "neu-button whitespace-nowrap rounded-md px-2.5 py-1.5 text-start font-semibold";
const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  cn(navButtonClass, isActive && "neu-pressed");

/** The one Hosted Braino-shaped app bar carried by every self-hosted page. */
export function SiteHeader({
  user,
  isOwner = false,
  onboarding = false,
  origin,
  initialized = true,
  theme = "auto",
  rail = false,
}: SiteHeaderProps) {
  const t = useT();
  const location = useLocation();
  return (
    <AppHeader
      contained={!rail}
      home={
        <h1 className="m-0 leading-none">
          <NavLink
            to="/"
            className="inline-flex items-center hover:opacity-80"
            aria-label={t("Braino home")}
          >
            <BrainoMark height={28} />
          </NavLink>
        </h1>
      }
      badges={<VersionPill />}
      {...(user
        ? {
            navigation: ({ onNavigate }: { onNavigate?: () => void }) => (
              <>
                {onboarding ? null : (
                  <NavButtons
                    user={user}
                    isOwner={isOwner}
                    origin={origin}
                    onNavigate={onNavigate}
                  />
                )}
                {/* Only the index route handles sign-out. */}
                <Form method="post" action="/?index" className="contents">
                  <input type="hidden" name="intent" value="signout" />
                  <button type="submit" className={navButtonClass}>
                    {t("Sign out")}
                  </button>
                </Form>
              </>
            ),
          }
        : {})}
      signedOutAction={
        !user && initialized ? (
          <NavLink
            to="/"
            className="neu-button whitespace-nowrap rounded-md px-3 py-1.5 font-semibold"
          >
            {t("Sign in")}
          </NavLink>
        ) : null
      }
      utilities={
        <>
          <ThemeMenu theme={theme} />
          <LanguageMenu location={location} />
        </>
      }
      menuLabel={t("Open navigation menu")}
      navigationLabel={t("Navigation")}
    />
  );
}

function NavButtons({
  user,
  isOwner,
  origin,
  onNavigate,
}: {
  user: CurrentUser;
  isOwner: boolean;
  origin: string | undefined;
  onNavigate?: () => void;
}) {
  const t = useT();
  return (
    <>
      <NavLink to="/" end className={navLinkClass} onClick={onNavigate}>
        {t("Workspace")}
      </NavLink>
      <NavLink to="/collaborators" className={navLinkClass} onClick={onNavigate}>
        {t("Collaborators")}
      </NavLink>
      <NavLink to="/agents/connect" className={navLinkClass} onClick={onNavigate}>
        {t("Agent access")}
      </NavLink>
      {isOwner ? (
        <>
          {/* Extensions are found on the marketplace alone (decision_01M9B6JG2RQZWKDR34M6P7TZG7). */}
          <a href={marketplaceUrl({ workspace: origin })} className={navButtonClass}>
            {t("Extensions")}
          </a>
          <NavLink to="/admin" className={navLinkClass} onClick={onNavigate}>
            {t("Admin")}
          </NavLink>
        </>
      ) : null}
      <NavLink
        to={profilePath(user.username)}
        title={t("Your profile")}
        className={({ isActive }) => cn(navLinkClass({ isActive }), "max-w-48 truncate")}
        onClick={onNavigate}
      >
        {user.name}
      </NavLink>
    </>
  );
}
