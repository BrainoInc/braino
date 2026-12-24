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

// The Fireflies SVG preserves the gradients in its full-color mark.
export type PluginBrand = LogoId | "fireflies";

export type BuiltInPluginId = keyof typeof BUILT_IN_PLUGIN_BRANDS;

export function PluginLogo(
  props: { large?: boolean } & (
    | { brand: PluginBrand; pluginId?: never }
    | { pluginId: BuiltInPluginId; brand?: never }
  ),
) {
  const brand = props.brand ?? BUILT_IN_PLUGIN_BRANDS[props.pluginId];
  const size = props.large ? "size-14 rounded-2xl" : "size-10 rounded-xl";
  if (brand === "fireflies") {
    return (
      <span
        aria-hidden="true"
        className={classes("fireflies-logo shrink-0 bg-white shadow-sm", size)}
      />
    );
  }
  const logo = LOGOS[brand];
  return (
    <span
      aria-hidden="true"
      className={classes("flex shrink-0 items-center justify-center shadow-sm", size)}
      style={{ backgroundColor: logo.color }}
    >
      <svg viewBox="0 0 24 24" className={classes("fill-white", props.large ? "size-8" : "size-6")}>
        <title>{logo.name}</title>
        <path d={logo.path} />
      </svg>
    </span>
  );
}
