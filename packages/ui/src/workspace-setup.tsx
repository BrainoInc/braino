import { useT } from "@braino/shared/i18n/react";
import { type ReactNode, useState } from "react";
import { classes } from "./classes.js";
import {
  type CatalogCollection,
  CollectionRow,
  UseCaseSection,
  byUseCase,
} from "./collection-catalog.js";
/** A team is also asked how it communicates and whom to invite. */
export function setupSteps(personal: boolean): number {
  return personal ? 4 : 6;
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
/**
 * How a team communicates: the chat and meeting apps Braino can keep, each a
 * checkbox named `collection`. What is picked here is suggested first when
 * the team chooses its collections.
 */
export function CommunicationChoices({
  collections,
  base,
}: {
  collections: CatalogCollection[];
  base: string;
}) {
  const t = useT();
  const [on, setOn] = useState<string[]>([]);
  if (!collections.length)
    return (
      <p className="text-sm text-muted-foreground">
        {t("Nothing more to suggest from that. Add collections any time.")}
      </p>
    );
  return (
    <div className="neu-surface rounded-lg p-3">
      <UseCaseSection
        useCase="Team communication and meetings"
        collections={collections}
        keep={on}
        row={(collection) => (
          <CollectionRow
            collection={collection}
            href={`${base}/${collection.id}`}
            choose={{
              checked: on.includes(collection.id),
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
    </div>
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
export function CollectionChoices({
  collections,
  checked,
  base,
  submit,
  browse,
}: {
  collections: CatalogCollection[];
  checked: string[];
  base: string;
  submit: (label: string) => ReactNode;
  browse?: ReactNode;
}) {
  const t = useT();
  const [on, setOn] = useState<string[]>(checked);
  const chosen = collections.filter((c) => on.includes(c.id));
  const apps = new Set(chosen.flatMap((c) => (c.app ? [c.app] : []))).size;
  const groups = byUseCase(collections);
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
          keep={on}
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
      {suggested.length ? (
        <ul className="space-y-3">{suggested.map(section)}</ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("Nothing more to suggest from that. Add collections any time.")}
        </p>
      )}
      {browse ??
        (more.length ? (
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm font-semibold text-primary">
              {t("Browse every use case")}
            </summary>
            <ul className="space-y-3">{more.map(section)}</ul>
          </details>
        ) : null)}
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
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
      </div>
    </>
  );
}
