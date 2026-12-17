// Ported from hosted Braino: packages/web/app/lib/handle-format.ts.
import { type Translator, msg } from "@braino/shared/i18n";
import type { ReactTranslator } from "@braino/shared/i18n/react";

export const HANDLE_INPUT_PATTERN = "[a-z0-9][a-z0-9_\\-]*";

export const HANDLE_FORMAT_HELP = msg(
  "Use lowercase letters, numbers, hyphens, or underscores. Start with a letter or number.",
);

/** Which handle a field asks for. */
export type HandleKind = "workspace" | "collection";

// Each message names its handle in a whole sentence, so a language words it its own way.
const HANDLE_MESSAGES: Record<HandleKind, { format: string; required: string }> = {
  workspace: {
    format: msg(
      "Workspace handle can use lowercase letters, numbers, hyphens, or underscores, and must start with a letter or number.",
    ),
    required: msg("Workspace handle is required."),
  },
  collection: {
    format: msg(
      "Collection handle can use lowercase letters, numbers, hyphens, or underscores, and must start with a letter or number.",
    ),
    required: msg("Collection handle is required."),
  },
};

/** Why a handle field's value is not accepted, in the reader's language. */
export function handleValidityMessage(
  t: Translator | ReactTranslator,
  validity: ValidityState,
  kind: HandleKind,
): string {
  const messages = HANDLE_MESSAGES[kind];
  return t(validity.valueMissing ? messages.required : messages.format);
}

/** A server's handle error as a person reads it, in their language: the format
 *  rule in plain words, `validateRequestedCollectionHandle`'s other errors
 *  (from `@braino/shared`, which says them in English with the handle inside),
 *  or the error itself. */
export function friendlyHandleValidationError(
  t: Translator | ReactTranslator,
  message: string,
  kind: HandleKind,
): string {
  if (/expected kebab-case|lowercase kebab-case|URL-safe handle/i.test(message)) {
    return t(HANDLE_MESSAGES[kind].format);
  }
  const handle = /handle "(.*)"/.exec(message)?.[1];
  if (handle !== undefined) {
    const max = /is too long \(max (\d+) chars\)/.exec(message)?.[1];
    if (max) {
      return t('Collection handle "{handle}" is too long (max {max} chars).', {
        handle,
        max: Number(max),
      });
    }
    if (/must not contain '\/'/.test(message)) {
      return t("Collection handle \"{handle}\" must not contain '/'.", { handle });
    }
    if (/is reserved by collection's URL routing/.test(message)) {
      return t('Collection handle "{handle}" is reserved by collection\'s URL routing.', {
        handle,
      });
    }
  }
  return t(message);
}
