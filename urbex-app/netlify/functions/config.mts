import type { Config } from "@netlify/functions";

// Hands the public Mapbox token (MAPBOX_TOKEN env var) to the browser, so it never lives in git.
export default async () => {
  const token = Netlify.env.get("MAPBOX_TOKEN") ?? "";
  return new Response(`window.LPA_MAPBOX_TOKEN=${JSON.stringify(token)};`, {
    headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300" },
  });
};

export const config: Config = { path: "/config.js" };
