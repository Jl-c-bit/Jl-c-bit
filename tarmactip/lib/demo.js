// Sample data for `npm run demo`. Lives in memory only.
import { hashPassword } from "./auth.js";

export const DEMO_CENTER = { lat: 40.0, lng: -83.0 };

export async function seedDemo(store) {
  const pass = await hashPassword("demo-driver-1");
  const [you, a, b, c] = ["you", "ana", "bo", "cy"].map((n) => store.createUser(`${n}@demo.example`, pass));
  store.addIncome({ gross: 9900, kind: "sponsor", ref: "demo" });
  store.addSponsor({ name: "Example Tyres", blurb: "Sample sponsor", url: "https://example.com/", lat: DEMO_CENTER.lat - 0.003, lng: DEMO_CENTER.lng - 0.004, days: 30, paidCents: 9900, ref: "demo-pin" });
  const at = (dLat, dLng) => ({ lat: DEMO_CENTER.lat + dLat, lng: DEMO_CENTER.lng + dLng, accuracy: 10 });
  const add = (u, type, p, voters = []) => {
    const { report } = store.report(u, type, p, `ip-${u}`);
    for (const v of voters) store.vote(v, report.id, true, p, `ip-${v}`);
  };
  add(a, "police", at(0.002, 0.0015), [b]);
  add(b, "pothole", at(-0.004, 0.006), [a, c]);
  add(c, "crash", at(0.007, -0.006), [a, b]);
  add(a, "roadworks", at(-0.006, -0.008));
  add(you, "hazard", at(0.001, -0.009), [a, b]);
  add(you, "closure", at(-0.009, 0.001), [b, c]);
}
