import { mastheadPng, readMastheadToken } from "~/lib/masthead.server";

function encryptionKey(): string {
  const value = process.env.DOCO_ENCRYPTION_KEY?.trim();
  if (!value || value.length < 32) {
    throw new Error("DOCO_ENCRYPTION_KEY must contain at least 32 characters.");
  }
  return value;
}

/** The immutable newspaper masthead embedded by the Times email. Only titles
 * sealed by this Braino installation are rendered. */
export async function loader({ request }: { request: Request }) {
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const title = readMastheadToken(token, encryptionKey());
  if (!title) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(mastheadPng(title)), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
    },
  });
}
