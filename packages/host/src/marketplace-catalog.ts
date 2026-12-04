import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PluginManifest, parsePluginManifest } from "@braino/plugin-runtime";
import type { Bundle } from "sigstore";
import { verify } from "sigstore";

const releaseRoot = "https://github.com/BrainoInc/marketplace/releases/download/catalog";
const signingWorkflow =
  "https://github.com/BrainoInc/marketplace/.github/workflows/publish.yml@refs/heads/main";
export interface MarketplaceRelease {
  publisher: string;
  issuesUrl?: string;
  listing?: {
    support: "official" | "partner" | "community";
    categories: string[];
    featured: string[];
    documentationUrl: string;
    sourceUrl: string;
    iconUrl?: string;
    /** Plain text; a blank line starts a new paragraph. */
    about?: string;
    setup?: string[];
    screenshots?: { url: string; alt: string }[];
  };
  description: string;
  manifest: Readonly<PluginManifest>;
  digest: string;
}

export function publicLink(value: unknown): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

function plainText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== "string") return;
  const text = value.trim();
  return text && text.length <= maximum ? text : undefined;
}

export function listingMetadata(value: unknown): MarketplaceRelease["listing"] {
  if (!value || typeof value !== "object") return;
  const listing = value as Record<string, unknown>;
  const { support, categories, featured } = listing;
  const sourceUrl = publicLink(listing.sourceUrl);
  const documentationUrl = publicLink(listing.documentationUrl);
  if (
    (support !== "official" && support !== "community" && support !== "partner") ||
    !sourceUrl ||
    !documentationUrl ||
    !Array.isArray(categories) ||
    !categories.every((c) => typeof c === "string")
  )
    return;
  const iconUrl = publicLink(listing.iconUrl);
  const about = plainText(listing.about, 4000);
  const setup = (Array.isArray(listing.setup) ? listing.setup : [])
    .flatMap((step) => plainText(step, 500) ?? [])
    .slice(0, 12);
  const screenshots = (Array.isArray(listing.screenshots) ? listing.screenshots : [])
    .flatMap((shot) => {
      const url = publicLink(shot?.url);
      const alt = plainText(shot?.alt, 200);
      return url && alt ? [{ url, alt }] : [];
    })
    .slice(0, 6);
  return {
    support,
    categories,
    sourceUrl,
    documentationUrl,
    featured: Array.isArray(featured)
      ? featured.filter((f) => f === "noteworthy" || f === "popular")
      : [],
    ...(iconUrl ? { iconUrl } : {}),
    ...(about ? { about } : {}),
    ...(setup.length ? { setup } : {}),
    ...(screenshots.length ? { screenshots } : {}),
  };
}

class MissingDownload extends Error {}

async function download(url: string, maximumBytes: number) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (response.status === 404) throw new MissingDownload("Marketplace file not published.");
  if (!response.ok || !response.body) throw new Error("Marketplace download unavailable.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maximumBytes) {
      await reader.cancel();
      throw new Error("Marketplace download exceeds its size limit.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export function verifyMarketplaceComponent(bytes: Uint8Array, digest: string) {
  if (
    digest !== `sha256:${createHash("sha256").update(bytes).digest("hex")}` ||
    !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([0, 97, 115, 109, 13, 0, 1, 0]))
  ) {
    throw new Error("Plugin component does not match the reviewed release.");
  }
}

export async function downloadMarketplaceComponent(release: MarketplaceRelease) {
  if (!/^sha256:[a-f0-9]{64}$/.test(release.digest)) throw new Error("Invalid component digest.");
  const bytes = await download(`${releaseRoot}/${release.digest.slice(7)}.wasm`, 16 * 1024 * 1024);
  verifyMarketplaceComponent(bytes, release.digest);
  return bytes;
}

/**
 * The entries of one signed file of the reviewed catalog release, after
 * checking that the marketplace's publish workflow signed exactly these bytes.
 * `missing: "empty"` reads a file the catalog may not publish yet as no entries.
 */
export async function signedCatalogEntries(
  file: string,
  options: { maximumBytes: number; missing: "throw" | "empty" },
): Promise<unknown[]> {
  let bytes: Buffer;
  try {
    bytes = await download(`${releaseRoot}/${file}`, options.maximumBytes);
  } catch (error) {
    if (error instanceof MissingDownload && options.missing === "empty") return [];
    throw error;
  }
  const envelope = JSON.parse(bytes.toString());
  if (
    typeof envelope.payload !== "string" ||
    envelope.bundle?.dsseEnvelope ||
    !envelope.bundle?.messageSignature
  )
    throw new Error("Invalid signed marketplace catalog.");
  const payload = Buffer.from(envelope.payload, "base64");
  await verify(envelope.bundle as Bundle, payload, {
    tufCachePath: join(tmpdir(), "braino-marketplace-tuf"),
    certificateIdentityURI: signingWorkflow,
    certificateIssuer: "https://token.actions.githubusercontent.com",
  });
  const entries = JSON.parse(payload.toString());
  if (!Array.isArray(entries)) throw new Error("Invalid marketplace catalog.");
  return entries;
}

async function fetchCatalog(): Promise<MarketplaceRelease[]> {
  const entries = (await signedCatalogEntries("catalog.json", {
    maximumBytes: 4 * 1024 * 1024,
    missing: "throw",
  })) as (Record<string, unknown> | null)[];
  const seen = new Set<string>();
  const releases: MarketplaceRelease[] = [];
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.publisher !== "string" ||
      typeof entry.description !== "string" ||
      typeof entry.digest !== "string" ||
      !/^sha256:[a-f0-9]{64}$/.test(entry.digest)
    ) {
      throw new Error("Invalid marketplace listing.");
    }
    // Later protocol and capability versions may be offered by this same catalog.
    let manifest: Readonly<PluginManifest>;
    try {
      manifest = parsePluginManifest(entry.manifest);
    } catch {
      continue;
    }
    if (seen.has(manifest.id)) throw new Error("Duplicate marketplace plugin.");
    seen.add(manifest.id);
    const issuesUrl = publicLink(entry.issuesUrl);
    const listing = listingMetadata(entry.listing);
    releases.push({
      publisher: entry.publisher,
      ...(issuesUrl ? { issuesUrl } : {}),
      ...(listing ? { listing } : {}),
      description: entry.description,
      manifest,
      digest: entry.digest,
    });
  }
  return releases;
}
let cached: { until: number; result: Promise<MarketplaceRelease[]> } | undefined;
export function marketplaceCatalog() {
  if (!cached || cached.until <= Date.now()) {
    const result = fetchCatalog().catch((error) => {
      if (cached?.result === result) cached = undefined;
      throw error;
    });
    cached = { until: Date.now() + 60000, result };
  }
  return cached.result;
}
