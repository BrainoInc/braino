import type { CollectionRole } from "@braino/db";
import { WRITABLE_TYPES } from "@braino/shared";
import { msg } from "@braino/shared/i18n";
import { useT } from "@braino/shared/i18n/react";

export const ROLE_LABELS: Record<CollectionRole, string> = {
  owner: msg("Owner"),
  writer: msg("Writer"),
  reader: msg("Reader"),
};

export function WriteTypeSelect({ selected }: { selected?: string[] }) {
  const t = useT();
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{t("Per-type writes for readers")}</span>
      <select
        name="write_types"
        multiple
        defaultValue={selected?.includes("*") ? [] : selected}
        className="min-h-28 w-full rounded-md px-3 py-2 text-sm"
      >
        {WRITABLE_TYPES.map((type) => (
          <option value={type} key={type}>
            {type}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RoleSelect({ value }: { value?: CollectionRole }) {
  const t = useT();
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{t("Role")}</span>
      <select
        name="role"
        defaultValue={value ?? "writer"}
        className="w-full rounded-md px-3 py-2 text-sm"
      >
        <option value="owner">{t(ROLE_LABELS.owner)}</option>
        <option value="writer">{t(ROLE_LABELS.writer)}</option>
        <option value="reader">{t(ROLE_LABELS.reader)}</option>
      </select>
    </label>
  );
}

export function Field({
  label,
  ...input
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <input
        {...input}
        className="w-full rounded-md px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}

export function InvitationFields() {
  const t = useT();
  return (
    <>
      <div className="sm:col-span-2">
        <Field label={t("Email")} name="email" type="email" required />
      </div>
      <RoleSelect />
      <WriteTypeSelect />
    </>
  );
}
