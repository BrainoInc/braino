// GET /healthz/qdrant: whether the configured Qdrant accepts traffic, for an
// uptime monitor (ported from hosted Braino's healthz.qdrant). An instance
// without QDRANT_URL answers 503 too: retrieval has nowhere to go.
import { QdrantVectorStore } from "@braino/index/qdrant-vector-store";

const headers = { "Cache-Control": "no-store" };

export async function loader(): Promise<Response> {
  try {
    const url = process.env.QDRANT_URL?.trim();
    if (!url) throw new Error("Qdrant is not configured");
    const apiKey = process.env.QDRANT_API_KEY?.trim();
    await new QdrantVectorStore({
      url,
      ...(apiKey ? { apiKey } : {}),
      collection: "braino_embeddings",
      dimensions: 1536,
      timeoutMs: 5_000,
    }).assertReady();
    return Response.json({ ok: true }, { headers });
  } catch {
    // The configured URL and key stay server-side; upstream errors can echo
    // request details, so the public probe and its log use one safe message.
    console.error("[healthz/qdrant] Qdrant unavailable");
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
