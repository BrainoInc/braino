// Run after review on main. The same preparation step validates pull requests without signing.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { verifyMarketplaceComponent } from "../packages/host/dist/marketplace-catalog.js";
import { parsePluginManifest } from "../packages/plugin-runtime/dist/index.js";
const require = createRequire(new URL("../packages/host/package.json", import.meta.url));
const root = resolve(import.meta.dirname, "..");
const out = process.argv[2];
if (!out) throw new Error("Pass an output directory.");
await mkdir(out, { recursive: true });
const listings = JSON.parse(await readFile(join(root, "marketplace/plugins.json"), "utf8"));
const releases = [];
for (const entry of listings) {
  const manifest = parsePluginManifest(
    JSON.parse(await readFile(join(root, entry.manifest), "utf8")),
  );
  if (releases.some((r) => r.manifest.id === manifest.id))
    throw new Error("Plugin identifiers must be unique.");
  if (!entry.publisher?.trim() || !entry.description?.trim())
    throw new Error("A publisher and description are required.");
  let component;
  let digest = entry.digest;
  if (entry.url) {
    const url = new URL(entry.url);
    if (
      url.origin !== "https://github.com" ||
      !/^\/[\w.-]+\/[\w.-]+\/releases\/download\/[^/]+\/[^/]+$/.test(url.pathname)
    )
      throw new Error("Expected a tagged GitHub release asset.");
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error("Component download failed.");
    component = Buffer.from(await response.arrayBuffer());
  } else {
    component = await readFile(join(root, entry.component));
    digest = `sha256:${createHash("sha256").update(component).digest("hex")}`;
  }
  if (component.length > 16 * 1024 * 1024) throw new Error("Component is too large.");
  verifyMarketplaceComponent(component, digest);
  await writeFile(join(out, `${digest.slice(7)}.wasm`), component);
  releases.push({
    publisher: entry.publisher,
    description: entry.description,
    manifest,
    digest,
  });
}
const payload = Buffer.from(JSON.stringify(releases));
if (process.argv.includes("--sign")) {
  const { sign } = require("sigstore");
  const envelope = { payload: payload.toString("base64"), bundle: await sign(payload) };
  await writeFile(join(out, "catalog.json"), JSON.stringify(envelope));
}
console.log(
  "Validated",
  releases.length,
  "releases. Catalog digest:",
  createHash("sha256").update(payload).digest("hex"),
);
