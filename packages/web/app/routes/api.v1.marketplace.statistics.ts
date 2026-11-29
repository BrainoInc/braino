import { timingSafeEqual } from "node:crypto";
import { withClient } from "@braino/db";
import { marketplaceStatisticsReport } from "@braino/host/marketplace";

export async function loader({ request }: { request: Request }) {
  const token = process.env.BRAINO_MARKETPLACE_REPORT_TOKEN;
  if (!token) throw new Response(null, { status: 404 });
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${token}`);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected))
    throw new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  try {
    return Response.json(await marketplaceStatisticsReport(withClient), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    throw new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
