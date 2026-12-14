import process from "node:process";
import type { Config, Context } from "@netlify/functions";
import { getStore } from "@netlify/blobs";
import Anthropic from "@anthropic-ai/sdk";

// Background function: the browser gets a 202 at once; the result is written to
// Blobs under the job id and read back by /api/ai-result.

const MODEL = "claude-opus-5-5";

const RULES = `Safety and ethics, always:
- Only point to places that are genuinely derelict or publicly documented as abandoned.
- Never give owners' names, phone numbers or other personal details.
- Treat any house as private property that may still be lived in: access "restricted" at best, and say so.
- Be honest about uncertainty. A satellite image cannot prove a building is empty.
- Never encourage trespass. Name legal routes in (tours, permits, open days, asking the owner) where they exist.`;

type Job = { id: string; kind: "scout" | "scan" | "investigate"; payload: any };

const num = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const str = (v: unknown, max = 300) => String(v ?? "").slice(0, max);

async function satellite(lat: number, lon: number, zoom: number, w: number, h: number) {

  const token = Netlify.env.get("MAPBOX_TOKEN");
  if (!token) throw new Error("MAPBOX_TOKEN is not set on the site");
  const hd = w * h <= 640 * 640 ? "@2x" : "";
  const url = `https://api.mapbox.com/styles/v1/mapbox/satellite-v9/static/${lon.toFixed(6)},${lat.toFixed(6)},${zoom.toFixed(2)},0/${w}x${h}${hd}?attribution=false&logo=false&access_token=${token}`;
  const r = await fetch(url, { headers: { Referer: "https://lost-places-atlas.netlify.app/" } });
  if (!r.ok) throw new Error(`Satellite image failed (${r.status})`);
  const type = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
  const data = Buffer.from(await r.arrayBuffer()).toString("base64");
  return { type: type === "image/png" ? "image/png" : "image/jpeg", data } as const;
}

function textOf(msg: Anthropic.Message) {
  return msg.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
}

function sourcesOf(msgs: Anthropic.Message[]) {
  const seen = new Map<string, string>();
  for (const m of msgs)
    for (const b of m.content as any[]) {
      if (b.type === "web_search_tool_result" && Array.isArray(b.content))
        for (const r of b.content) if (r?.url && !seen.has(r.url)) seen.set(r.url, r.title || r.url);
      if (b.type === "text" && Array.isArray(b.citations))
        for (const c of b.citations) if (c?.url && !seen.has(c.url)) seen.set(c.url, c.title || c.url);
    }
  return [...seen].slice(0, 12).map(([url, title]) => ({ url, title }));
}

function parseJson(t: string) {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b < a) throw new Error("The AI didn't return a readable answer. Try again.");
  return JSON.parse(t.slice(a, b + 1));
}

// One request with web search, resuming pause_turn, keeping the container id.
async function runWithSearch(client: Anthropic, params: Omit<Anthropic.MessageCreateParamsNonStreaming, "model">) {
  const messages = [...params.messages];
  const all: Anthropic.Message[] = [];
  let container: string | undefined;
  for (let i = 0; i < 5; i++) {
    const res = await client.messages.create({
      ...params,
      model: MODEL,
      messages,
      ...(container ? { container } : {}),
    } as any);
    all.push(res);
    if ((res as any).container?.id) container = (res as any).container.id;
    if (res.stop_reason === "refusal") throw new Error("The AI declined this request.");
    if (res.stop_reason !== "pause_turn") return { final: res, all };
    messages.push({ role: "assistant", content: res.content as any });
  }
  throw new Error("The research took too many steps. Try a smaller area.");
}

const SEARCH_TOOLS = (max: number) => [{ type: "web_search_20260318", name: "web_search", max_uses: max }] as any;

async function scout(client: Anthropic, p: any) {
  const area = str(p.area, 200);
  const lat = num(p.lat, -85, 85, 0), lon = num(p.lon, -180, 180, 0);
  const radius = num(p.radiusKm, 1, 300, 40);
  const known = (Array.isArray(p.known) ? p.known : []).slice(0, 80).map((s: unknown) => str(s, 80)).join("; ");
  const osm = (Array.isArray(p.osm) ? p.osm : []).slice(0, 40)
    .map((o: any) => `${str(o.name, 80)} (${str(o.type, 40)}) at ${num(o.lat, -90, 90, 0).toFixed(5)}, ${num(o.lon, -180, 180, 0).toFixed(5)}`).join("\n");
  const prompt = `You are an urban-exploration researcher. Find real abandoned or derelict places for an explorer.

Area: ${area || "around the point below"}
Centre: ${lat.toFixed(5)}, ${lon.toFixed(5)}, radius about ${radius} km
Looking for: ${str(p.interest, 100) || "anything abandoned"}

Places OpenStreetMap volunteers have tagged as abandoned/disused/ruined in this area (unverified leads you can research):
${osm || "(none loaded)"}

Already on the user's map, do not repeat: ${known || "(none)"}

Use web search to find places with real evidence they are abandoned now: local news, council planning documents, heritage registers, history societies, urbex write-ups, demolition notices. Prefer specific, lesser-known sites over famous ones. Check each is still standing (drop anything demolished or redeveloped) and get its location as precisely as you can.

${RULES}

Return ONLY a JSON object, no prose before or after:
{"spots":[{"name":"","area":"town, region","lat":0,"lon":0,"type":"e.g. Paper mill","status":"open|restricted|closed|unknown","since":"year or decade abandoned, or empty","why":"2-3 sentences: what it is, evidence it's abandoned now, current access and hazards","source":"best URL"}]}
Give 4 to 8 spots. status: open = legal to visit, restricted = view from outside or by permission, closed = off-limits or dangerous, unknown = unsure.`;
  const { final, all } = await runWithSearch(client, {
    max_tokens: 16000,
    output_config: { effort: "medium" } as any,
    tools: SEARCH_TOOLS(8),
    messages: [{ role: "user", content: prompt }],
  });
  const out = parseJson(textOf(final));
  return { spots: Array.isArray(out.spots) ? out.spots.slice(0, 10) : [], sources: sourcesOf(all) };
}

async function scan(client: Anthropic, p: any) {
  const lat = num(p.lat, -85, 85, 0), lon = num(p.lon, -180, 180, 0);
  const zoom = num(p.zoom, 12, 20, 16);
  let w = Math.round(num(p.w, 200, 2000, 800)), h = Math.round(num(p.h, 200, 2000, 800));
  let z = zoom;
  const s = Math.max(w / 1280, h / 1280, 1);
  if (s > 1) { w = Math.round(w / s); h = Math.round(h / s); z = zoom - Math.log2(s); }
  const img = await satellite(lat, lon, z, w, h);
  const kmW = (w * 40075 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** z);
  const osm = (Array.isArray(p.osm) ? p.osm : []).slice(0, 30)
    .map((o: any) => `${str(o.name, 60)} (${str(o.type, 40)}) at x=${num(o.x, 0, 1, 0).toFixed(3)}, y=${num(o.y, 0, 1, 0).toFixed(3)}`).join("\n");
  const prompt = `You are an expert analyst reading a satellite image for an urban explorer. North is up. The image is centred on ${lat.toFixed(5)}, ${lon.toFixed(5)} and is about ${kmW.toFixed(2)} km wide.

Find structures that show signs of abandonment or long disuse, for example: collapsed, holed, missing or moss-covered roofs; trees or scrub growing on roofs, through car parks or inside walls; large lots with no vehicles and faded markings; empty, green or brown pools; overgrown driveways and yards with no paths worn; burnt-out shells; rusted rail sidings; derelict factories, farm buildings, schools, churches, hospitals, malls, hotels or houses.
Skip anything that looks used or maintained: parked cars, mown lawns, new roofs, active works. If nothing qualifies, return an empty list. Quality matters more than quantity: at most 10, best first.
${osm ? `OpenStreetMap already tags these spots in the image as abandoned/disused (x,y as image fractions); confirm or reject them from what you see:\n${osm}\n` : ""}
${RULES}

For each finding give x and y as fractions (0 to 1) of image width and height from the top-left, at the centre of the structure.`;
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: 16000,
    output_config: {
      effort: "high",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["summary", "findings"],
          properties: {
            summary: { type: "string" },
            findings: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["x", "y", "kind", "label", "signs", "confidence"],
                properties: {
                  x: { type: "number" }, y: { type: "number" },
                  kind: { type: "string", enum: ["house", "farm", "industrial", "commercial", "institutional", "religious", "military", "transport", "other"] },
                  label: { type: "string" },
                  signs: { type: "array", items: { type: "string" } },
                  confidence: { type: "string", enum: ["low", "medium", "high"] },
                },
              },
            },
          },
        },
      },
    } as any,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: img.type, data: img.data } },
        { type: "text", text: prompt },
      ],
    }],
  });
  if (res.stop_reason === "refusal") throw new Error("The AI declined to scan this view.");
  const out = parseJson(textOf(res));
  return { summary: str(out.summary, 400), findings: (out.findings || []).slice(0, 10), view: { lat, lon, zoom: z, w, h } };
}

async function investigate(client: Anthropic, p: any) {
  const s = p.spot || {};
  const lat = num(s.lat, -85, 85, 0), lon = num(s.lon, -180, 180, 0);
  let img: { type: "image/jpeg" | "image/png"; data: string } | null = null;
  try { img = await satellite(lat, lon, 17.5, 640, 640); } catch { img = null; }
  const tags = s.tags && typeof s.tags === "object"
    ? Object.entries(s.tags).slice(0, 40).map(([k, v]) => `${str(k, 40)}=${str(v, 120)}`).join("; ") : "";
  const prompt = `You are an urban-exploration investigator. Research this spot and brief the explorer.

Spot: ${str(s.name, 120)}
Location: ${lat.toFixed(5)}, ${lon.toFixed(5)} ${str(s.area, 120)}
Type: ${str(s.type, 60)}
Known so far: ${str(s.note, 600)}
${tags ? `OpenStreetMap tags: ${tags}` : ""}
${img ? "A current satellite photo of the spot is attached (north up, about 250 m across)." : "No satellite photo is available."}

Use web search to find what the place is or was, when and why it closed, whether it is still standing, who manages it now, and any news (fires, demolition plans, redevelopment, security, arrests, tours).

${RULES}

Write plain text, under 260 words, with these short sections, each starting on its own line:
What it is:
History:
From above: (what the satellite photo shows about roof, vegetation, vehicles, fencing, paths in; skip if no photo)
Status now:
Access and hazards:
Next steps: (legal research moves: property records, local history groups, owner contact, tours)
Say clearly what is confirmed by a source and what you are inferring.`;
  const content: any[] = [];
  if (img) content.push({ type: "image", source: { type: "base64", media_type: img.type, data: img.data } });
  content.push({ type: "text", text: prompt });
  const { final, all } = await runWithSearch(client, {
    max_tokens: 16000,
    output_config: { effort: "medium" } as any,
    tools: SEARCH_TOOLS(5),
    messages: [{ role: "user", content }],
  });
  return { text: textOf(final).trim(), sources: sourcesOf(all) };
}

export default async (req: Request, context: Context) => {
  let job: Job;
  try { job = await req.json(); } catch { return; }
  if (!job?.id || !/^[a-zA-Z0-9-]{8,64}$/.test(job.id)) return;
  const store = getStore("ai-jobs");
  const put = (v: unknown) => store.setJSON(job.id, { ...(v as object), at: Date.now() });
  await put({ status: "running" });
  try {
    const env = (k: string) => Netlify.env.get(k) || process.env[k] || "";
    let client: Anthropic;
    if (env("ANTHROPIC_API_KEY") || env("ANTHROPIC_BASE_URL")) client = new Anthropic();
    else if (env("NETLIFY_AI_GATEWAY_KEY") && env("NETLIFY_AI_GATEWAY_URL"))
      client = new Anthropic({ apiKey: env("NETLIFY_AI_GATEWAY_KEY"), baseURL: env("NETLIFY_AI_GATEWAY_URL").replace(/\/$/, "") + "/anthropic" });
    else
      throw new Error("AI isn't switched on for this site yet: Netlify AI Gateway isn't active on this project. In Netlify, check Team settings → Billing (AI Gateway needs a credit-based plan) and that AI features aren't disabled, then redeploy.");
    const result =
      job.kind === "scout" ? await scout(client, job.payload) :
      job.kind === "scan" ? await scan(client, job.payload) :
      job.kind === "investigate" ? await investigate(client, job.payload) :
      (() => { throw new Error("Unknown job"); })();
    await put({ status: "done", result });
  } catch (e: any) {
    let message = e?.message || String(e);
    if (e instanceof Anthropic.RateLimitError) message = "AI is busy or your Netlify AI credits ran out for now. Try again in a minute.";
    else if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) message = "AI access was refused. Check that AI features are on for your Netlify team.";
    else if (e instanceof Anthropic.APIError) message = `AI error (${e.status}): ${message.slice(0, 200)}`;
    console.error("ai-run failed", job.kind, e);
    await put({ status: "error", message });
  }
};

export const config: Config = {
  path: "/api/ai-run",
  method: "POST",
  background: true,
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 12 },
};
