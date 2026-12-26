import { useT } from "@braino/shared/i18n/react";
import { type ReactNode, useState } from "react";
import { classes } from "./classes.js";
import {
  type CatalogCollection,
  CollectionRow,
  UseCaseSection,
  byUseCase,
} from "./collection-catalog.js";
/**
 * Every owner chooses how to set up, then answers who Braino is for. A team is
 * also asked how it communicates and whom to invite.
 */
export function setupSteps(personal: boolean): number {
  return personal ? 5 : 7;
}

export function SetupStep({ step, personal }: { step: number; personal: boolean | null }) {
  const t = useT();
  return (
    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
      {t("Step {step} of {steps}", { step, steps: setupSteps(personal ?? false) })}
    </p>
  );
}

export function WorkspaceAudience({
  name,
  personal,
  onChoose,
  offers,
}: {
  name: string;
  personal: boolean | null;
  onChoose: (personal: boolean) => void;
  offers?: Record<"team" | "personal", { price: string; detail: string; icon: ReactNode }>;
}) {
  const t = useT();
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-semibold">
        {t("Is this workspace for personal use or for a team?")}
      </legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(["personal", "team"] as const).map((value) => {
          const on = personal === (value === "personal");
          const offer = offers?.[value];
          return (
            <label
              key={value}
              className={classes(
                "flex cursor-pointer items-start gap-3 rounded-md p-4",
                personal !== null && on ? "neu-pressed ring-1 ring-primary" : "neu-button",
              )}
            >
              <input
                type="radio"
                name={name}
                value={value}
                required
                onChange={() => onChoose(value === "personal")}
                className="mt-1"
              />
              <span className="flex-1 space-y-1">
                <span className="flex items-center gap-2">
                  {offer?.icon}
                  <span className="text-sm font-semibold text-foreground">
                    {value === "personal" ? t("Personal use") : t("A team")}
                  </span>
                  {offer ? (
                    <span className="ms-auto rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                      {offer.price}
                    </span>
                  ) : null}
                </span>
                {offer ? (
                  <span className="block text-[11px] text-muted-foreground">{offer.detail}</span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
// These are answers to a question about the team, independent of which
// integrations are installed or available on this instance.
export const COMMUNICATION_TOOLS = [
  "Slack",
  "Microsoft Teams",
  "Google Chat",
  "WhatsApp",
  "Discord",
  "Email",
  "Google Meet",
  "Zoom",
  "Fireflies",
] as const;
export const OTHER_TOOLS_MAX_LENGTH = 200;

export function CommunicationChoices() {
  const t = useT();
  const [other, setOther] = useState(false);
  const choice =
    "neu-button flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-4 py-3 text-sm has-checked:bg-primary/10 has-checked:ring-1 has-checked:ring-primary";
  return (
    <fieldset className="space-y-4">
      <legend className="text-sm text-muted-foreground">{t("Select all that apply.")}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {COMMUNICATION_TOOLS.map((tool) => (
          <label key={tool} className={choice}>
            <input
              type="checkbox"
              name="communication"
              value={tool}
              className="size-4 shrink-0 accent-primary"
            />
            {tool === "Fireflies" ? (
              <span aria-hidden="true" className="fireflies-logo size-5 shrink-0" />
            ) : null}
            <span dir="auto">{tool === "Email" ? t("Email") : tool}</span>
          </label>
        ))}
        <label className={classes(choice, "sm:col-span-3")}>
          <input
            type="checkbox"
            name="not_listed"
            className="size-4 shrink-0 accent-primary"
            checked={other}
            onChange={(e) => setOther(e.currentTarget.checked)}
          />
          {t("Not listed")}
        </label>
      </div>
      {other ? (
        <label className="block space-y-2 text-sm">
          <span>{t("Other tools")}</span>
          <input
            type="text"
            name="other_tools"
            dir="auto"
            required
            maxLength={OTHER_TOOLS_MAX_LENGTH}
            placeholder={t("Separate names with commas")}
            className="block w-full rounded-md px-3 py-2.5"
          />
        </label>
      ) : null}
    </fieldset>
  );
}

export function UseAnswer({ answer, maxLength }: { answer?: string | null; maxLength: number }) {
  const t = useT();
  return (
    <label className="block">
      <span className="sr-only">{t("What will you use Braino for?")}</span>
      <textarea
        name="answer"
        rows={5}
        required
        maxLength={maxLength}
        defaultValue={answer ?? ""}
        // biome-ignore lint/a11y/noAutofocus: answering is the whole page
        autoFocus
        className="w-full rounded-md px-3 py-2 text-sm leading-relaxed text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}
export function InviteAddresses({ emails }: { emails?: string[] }) {
  const t = useT();
  const [rows, setRows] = useState(() =>
    Array.from({ length: Math.max(3, emails?.length ?? 0) }, (_, i) => i),
  );
  return (
    <>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row} className="flex items-center gap-2">
            <input
              type="email"
              name="email"
              defaultValue={emails?.[row]}
              placeholder={t("Their email")}
              aria-label={t("Their email")}
              className="min-w-0 flex-1 rounded-md px-3 py-2 text-sm outline-none focus:border-primary"
            />
            <button
              type="button"
              onClick={() => setRows((now) => now.filter((r) => r !== row))}
              aria-label={t("Remove")}
              className="rounded-md p-1.5"
            >
              <span aria-hidden>{"×"}</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => setRows((now) => [...now, Math.max(-1, ...now) + 1])}
        className="neu-button inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
      >
        <span aria-hidden>{"+"}</span>
        {t("Add another")}
      </button>
    </>
  );
}

// One native GitHub connection fills these three built-ins across two catalog use cases.
export const GITHUB_COLLECTIONS: readonly string[] = [
  "braino.codebase",
  "braino.github-pull-requests",
  "braino.github-issues",
];

export function CollectionChoices({
  collections,
  checked,
  base,
  submit,
  included,
}: {
  collections: CatalogCollection[];
  checked: string[];
  base: string;
  submit: (label: string) => ReactNode;
  included: string[];
}) {
  const t = useT();
  const [on, setOn] = useState<string[]>(checked);
  const chosen = collections.filter((c) => on.includes(c.id));
  const apps = new Set(chosen.flatMap((c) => (c.app ? [c.app] : []))).size;
  const github = collections
    .filter((c) => GITHUB_COLLECTIONS.includes(c.id))
    .sort((a, b) => GITHUB_COLLECTIONS.indexOf(a.id) - GITHUB_COLLECTIONS.indexOf(b.id));
  const groups = [
    ...byUseCase(collections.filter((c) => !GITHUB_COLLECTIONS.includes(c.id))),
    ...(github.length ? [{ useCase: "GitHub" as const, collections: github }] : []),
  ];
  const rank = (group: (typeof groups)[number]) =>
    checked.findIndex((id) => group.collections.some((c) => c.id === id));
  const suggested = groups.filter((g) => rank(g) >= 0).sort((a, b) => rank(a) - rank(b));
  const more = groups.filter((g) => rank(g) < 0);
  const section = ({ useCase, collections: offered }: (typeof groups)[number]) => {
    const picked = offered.filter((c) => on.includes(c.id)).length;
    return (
      <li key={useCase} className="neu-surface rounded-lg p-3">
        <UseCaseSection
          useCase={useCase}
          // What Braino suggested first, then the rest of the use case.
          collections={[...offered].sort(
            (a, b) => Number(checked.includes(b.id)) - Number(checked.includes(a.id)),
          )}
          aside={
            <span className="text-[11px] text-muted-foreground">
              {t("{picked} of {count}", { picked, count: offered.length })}
            </span>
          }
          row={(collection) => (
            <CollectionRow
              collection={collection}
              href={`${base}/${collection.id}`}
              choose={{
                checked: on.includes(collection.id),
                recommended: checked.includes(collection.id),
                onChange: () =>
                  setOn((now) =>
                    now.includes(collection.id)
                      ? now.filter((id) => id !== collection.id)
                      : [...now, collection.id],
                  ),
              }}
            />
          )}
        />
      </li>
    );
  };
  return (
    <>
      {included.length ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold">{t("Already in your workspace")}</p>
          <ul className="flex flex-wrap gap-1.5">
            {included.map((name) => (
              <li key={name} className="rounded-md bg-primary/10 px-2 py-1 text-xs">
                {name}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className="space-y-3">{[...suggested, ...more].map(section)}</ul>
      <footer className="sticky bottom-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-card py-3">
        {submit(
          t("{count, plural, =0 {Continue} one {Add # collection} other {Add # collections}}", {
            count: chosen.length,
          }),
        )}
        <span className="text-[11px] text-muted-foreground">
          {apps > 0
            ? t(
                "{count, plural, one {You'll connect # app next.} other {You'll connect # apps next.}}",
                {
                  count: apps,
                },
              )
            : null}
        </span>
      </footer>
    </>
  );
}
