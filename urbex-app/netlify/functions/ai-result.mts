import type { Config } from "@netlify/functions";
import { getStore } from "@netlify/blobs";

export default async (req: Request) => {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) return Response.json({ error: "bad id" }, { status: 400 });
  const job = await getStore("ai-jobs").get(id, { type: "json" });
  if (!job) return Response.json({ status: "queued" });
  return Response.json(job, { headers: { "cache-control": "no-store" } });
};

export const config: Config = { path: "/api/ai-result", method: "GET" };
