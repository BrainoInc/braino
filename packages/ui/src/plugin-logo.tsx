import { classes } from "./classes.js";
import { LOGOS, type LogoId } from "./logos.js";

export type { LogoId } from "./logos.js";

export const BUILT_IN_PLUGIN_BRANDS = {
  "anthropic-chat": "claude",
  "ollama-chat": "ollama",
  "ollama-embedding": "ollama",
  "openai-chat": "openai",
  "openai-embedding": "openai",
  "voyage-embedding": "voyage",
  slack: "slack",
  resend: "resend",
  smtp: "mail",
} as const satisfies Record<string, LogoId>;

export type BuiltInPluginId = keyof typeof BUILT_IN_PLUGIN_BRANDS;

export function PluginLogo(
  props: { large?: boolean } & (
    | { brand: LogoId; pluginId?: never }
    | { pluginId: BuiltInPluginId; brand?: never }
  ),
) {
  const brand = props.brand ?? BUILT_IN_PLUGIN_BRANDS[props.pluginId];
  const logo = LOGOS[brand];
  return (
    <span
      aria-hidden="true"
      className={classes(
        "flex shrink-0 items-center justify-center rounded-xl shadow-sm",
        props.large ? "size-14" : "size-10",
      )}
      style={{ backgroundColor: logo.color }}
    >
      <svg viewBox="0 0 24 24" className={classes("fill-white", props.large ? "size-8" : "size-6")}>
        <title>{logo.name}</title>
        <path d={logo.path} />
      </svg>
    </span>
  );
}
