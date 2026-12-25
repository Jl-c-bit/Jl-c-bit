const $ = (id) => document.getElementById(id);
const api = async (path, body) => {
  const res = await fetch(`/api/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: res.status });
  return data;
};
const LOOK = {
  police: ["#7db4ff", '<path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/>'],
  crash: ["#ff7a5c", '<path d="M12 2v5M4 6l4 4M20 6l-4 4M3 14h5M16 14h5M12 13v0M7 21l3-4M17 21l-3-4"/>'],
  hazard: ["#ffc21a", '<path d="M12 4v10M12 19.5v.1"/>'],
  closure: ["#ff7a5c", '<path d="M4 12h16"/>'],
  roadworks: ["#ff9f43", '<path d="M12 4l6 16H6zM9 13h6"/>'],
  pothole: ["#ffc21a", '<path d="M2 10h4c1 7 11 7 12 0h4"/>'],
};
const sign = (type, cls = "") => {
  const el = document.createElement("div");
  el.className = `sign ${cls}`;
  el.style.setProperty("--c", LOOK[type][0]);
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${LOOK[type][1]}</svg>`; // constant markup only
  return el;
};
const text = (tag, s) => Object.assign(document.createElement(tag), { textContent: s });
let toastTimer;
const toast = (s) => {
  $("toast").textContent = s; $("toast").hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
};

const cfg = await api("config");
const money = (c) => new Intl.NumberFormat(undefined, { style: "currency", currency: cfg.currency }).format(c / 100);
const dist = (m) => {
  if (/-(US|GB|LR)$/.test(navigator.language)) return m < 160 ? `${Math.round(m * 3.281 / 50) * 50} ft` : `${(m / 1609.34).toFixed(1)} mi`;
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
};
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

// ---- Map ----
const map = L.map("map", { zoomControl: false }).setView([40, -83], 14);
map.attributionControl.setPrefix(false);
if (cfg.mapboxToken)
  L.tileLayer("https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/512/{z}/{x}/{y}@2x?access_token={t}", {
    t: cfg.mapboxToken, tileSize: 512, zoomOffset: -1, maxZoom: 20,
    attribution: '© <a href="https://www.mapbox.com/about/maps/">Mapbox</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
else
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);

let me = null, meMarker, follow = true, wakeLock;
function moved(p) {
  const first = !me;
  me = p;
  if (!meMarker) meMarker = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "", html: '<div class="me"></div>', iconSize: [22, 22] }), zIndexOffset: 1000, interactive: false }).addTo(map);
  meMarker.setLatLng([p.lat, p.lng]);
  if (follow) map.setView([p.lat, p.lng], first ? 15 : map.getZoom());
  if (first) refresh();
  showAhead(); trackRoute();
}
map.on("dragstart", () => (follow = false));
$("locate").onclick = () => { follow = true; me ? map.setView([me.lat, me.lng], 16) : toast("We don't have your location yet."); };

// ---- Reports ----
let reports = [];
const markers = new Map(), dismissed = new Set();
let offers = {}, plus = null, fund = { free: 0, paidToDrivers: 0 };
const sponsorPins = L.layerGroup().addTo(map);
async function loadOffers() {
  try { ({ offers, plus, fund } = await api("offers")); } catch { return; }
  for (const b of $("types").children) {
    const o = offers[b.dataset.type];
    b.classList.toggle("none", !o?.cents);
    b.querySelector("small").textContent = o?.cents ? `Earn ${money(o.cents)}` : "No tip right now";
  }
  const why = Object.values(offers).some((o) => o.cents) ? "" : Object.values(offers)[0]?.why;
  $("report-note").textContent = why === "you" ? "You've reached today's earning limit. Reports still help other drivers."
    : why === "today" ? "Today's tips have all been claimed. They reset at midnight UTC."
    : why ? "The tip fund is empty, so reports don't pay right now. They still help other drivers."
    : `We set your tip aside when you report. It's yours once ${cfg.confirmationsNeeded} other drivers confirm.`;
}
function showSponsors(list) {
  sponsorPins.clearLayers();
  for (const s of list) {
    const box = document.createElement("div"), a = text("a", "Visit website");
    a.href = s.url; a.target = "_blank"; a.rel = "noopener sponsored";
    box.append(text("strong", s.name), text("div", s.blurb), a);
    const label = text("div", `Sponsor: ${s.name}`); label.className = "sponsor";
    L.marker([s.lat, s.lng], { title: `Sponsor: ${s.name}`, zIndexOffset: -500, icon: L.divIcon({ className: "", html: label, iconSize: [0, 0] }) }).bindPopup(box).addTo(sponsorPins);
  }
}
async function refresh() {
  loadOffers();
  const c = map.getCenter();
  const radius = Math.min(100000, Math.max(3000, map.distance(c, map.getBounds().getNorthEast())));
  try { const near = await api(`reports?lat=${c.lat}&lng=${c.lng}&radius=${radius}`); reports = near.reports; showSponsors(near.sponsors); } catch { return; }
  const ids = new Set(reports.map((r) => r.id));
  for (const [id, m] of markers) if (!ids.has(id)) { m.remove(); markers.delete(id); }
  for (const r of reports) {
    markers.get(r.id)?.remove();
    const label = `${cfg.types[r.type].label}, ${ago(r.createdAt)}`;
    const m = L.marker([r.lat, r.lng], { title: label, alt: label, icon: L.divIcon({ className: "", html: sign(r.type, r.confirmed ? "" : "maybe"), iconSize: [44, 44] }) }).addTo(map);
    m.on("click", () => { picked = r.id; showAhead(); });
    markers.set(r.id, m);
  }
  showAhead();
}
map.on("moveend", refresh);
setInterval(() => document.hidden || refresh(), 10000);

let picked = null, shown = null;
const spoken = new Set();
function speak(r) {
  if (spoken.has(r.id) || !window.speechSynthesis) return;
  spoken.add(r.id);
  speechSynthesis.speak(new SpeechSynthesisUtterance(`${cfg.types[r.type].label} reported nearby`));
}
const away = (r) => map.distance([me.lat, me.lng], [r.lat, r.lng]);
function showAhead() {
  let r = reports.find((x) => x.id === picked);
  if (!r) {
    picked = null;
    r = me && reports.filter((x) => !x.mine && !dismissed.has(x.id) && away(x) < 1000).sort((a, b) => away(a) - away(b))[0];
  }
  shown = r || null;
  $("alert").hidden = !r;
  if (!r) return;
  $("alert-sign").replaceChildren(sign(r.type, r.confirmed ? "big" : "big maybe"));
  $("alert-title").textContent = me ? `${cfg.types[r.type].label}, ${dist(away(r))} away` : cfg.types[r.type].label;
  $("alert-sub").textContent = `${r.mine ? "Your report, " : ""}${ago(r.createdAt)}. ${r.confirms ? `${r.confirms} confirmed` : "Not confirmed yet"}`;
  if (plus && me && !r.mine && away(r) < 1000) speak(r);
  $("alert-vote").hidden = r.mine || r.voted || !me || away(r) > cfg.voteRadiusM;
}
$("alert-sign").onclick = $("alert-title").onclick = () => { if (shown) dismissed.add(shown.id); picked = null; showAhead(); };
$("alert-vote").onclick = async (e) => {
  const there = e.target.dataset.there;
  if (there === undefined || !shown) return;
  if (!cfg.user) return openAuth();
  const id = shown.id;
  try {
    await api(`reports/${id}/vote`, { there: there === "1", ...me });
    dismissed.add(id); picked = null;
    toast(there === "1" ? "Thanks, confirmed." : "Thanks, noted as gone.");
  } catch (err) { fail(err); }
  refresh(); balance();
};
const fail = (err) => (err.status === 401 ? openAuth() : toast(err.message));

// ---- Reporting ----
let passengerUntil = 0;
for (const [type, t] of Object.entries(cfg.types)) {
  const b = document.createElement("button"), words = text("span", t.label);
  words.append(text("small", ""));
  b.dataset.type = type;
  b.append(sign(type), words);
  b.onclick = async () => {
    $("report-dlg").close();
    if (!me) return toast("We don't have your location yet.");
    try {
      const r = await api("reports", { type, ...me });
      toast(r.duplicate ? "Already on the map. We counted yours as a confirmation." : r.report.tip ? `Reported. ${money(r.report.tip)} is set aside for you once ${cfg.confirmationsNeeded} other drivers confirm it.` : "Reported. Thanks for helping other drivers. This one doesn't carry a tip.");
    } catch (err) { fail(err); }
    refresh(); balance();
  };
  $("types").append(b);
}
$("report").onclick = () => {
  if (!cfg.user) return openAuth();
  const locked = me?.speed > 2.5 && Date.now() > passengerUntil;
  $("moving").hidden = !locked; $("picker").hidden = locked;
  $("report-dlg").showModal();
};
$("passenger").onclick = () => { passengerUntil = Date.now() + 15 * 60000; $("moving").hidden = true; $("picker").hidden = false; };
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));

// ---- Account ----
let signup = true;
function openAuth() { if (!$("auth-dlg").open) $("auth-dlg").showModal(); }
$("auth-swap").onclick = () => {
  signup = !signup;
  $("auth-h").textContent = signup ? "Create your account" : "Sign in";
  $("auth-go").textContent = signup ? "Create account" : "Sign in";
  $("auth-swap").textContent = signup ? "I already have an account" : "I need an account";
  $("auth").password.autocomplete = signup ? "new-password" : "current-password";
  $("adult").hidden = !signup; $("auth-err").textContent = "";
};
$("auth").onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target; $("auth-go").disabled = true; $("auth-err").textContent = "";
  try {
    cfg.user = await api(signup ? "signup" : "login", { email: f.email.value, password: f.password.value, adult: f.adult.checked });
    f.reset(); $("auth-dlg").close(); balance(); refresh();
  } catch (err) { $("auth-err").textContent = err.message; }
  $("auth-go").disabled = false;
};
$("logout").onclick = async () => { await api("logout", {}); location.assign("/"); };

let earn;
const KINDS = { report: "Report confirmed", confirm: "Confirmed a report", payout: "Cash-out", payout_returned: "Cash-out returned" };
async function balance() {
  if (!cfg.user) return;
  try { earn = await api("earnings"); } catch { return; }
  $("wallet").textContent = money(earn.available + earn.onHold);
  $("wallet").setAttribute("aria-label", `Your tips: ${$("wallet").textContent}`);
  $("w-avail").textContent = money(earn.available);
  $("w-sub").textContent = `ready to cash out. ${money(earn.onHold)} on hold for checks, ${earn.pendingReports} ${earn.pendingReports === 1 ? "report" : "reports"} waiting for confirmation.`;
  const setup = earn.payoutsEnabled && !earn.payoutReady;
  $("cashout").textContent = setup ? "Set up bank payouts" : "Cash out";
  $("cashout").disabled = !earn.payoutsEnabled || (!setup && earn.available < cfg.minCashoutCents);
  $("w-note").textContent = !earn.payoutsEnabled ? "Cash-outs aren't switched on yet. Your balance is safe."
    : `Minimum cash-out is ${money(cfg.minCashoutCents)}. We review each one before it's sent.`;
  $("w-fund").textContent = `${cfg.fundSharePct}% of income from members and sponsors, after card fees and tax, goes into the tip fund. That also covers payout fees, so cashing out is free for you. Right now ${money(fund.free)} is in the fund, and drivers have earned ${money(fund.paidToDrivers)} so far.`;
  const open = earn.payouts.filter((p) => p.status === "review" || p.status === "sending");
  $("w-list").replaceChildren(
    ...open.map((p) => row(`Cash-out being reviewed`, money(p.cents))),
    ...earn.history.map((h) => row(`${KINDS[h.kind]}, ${ago(h.createdAt)}`, money(h.cents))));
}
const row = (a, b) => { const li = document.createElement("li"); li.append(text("span", a), text("span", b)); return li; };
$("plus-open").onclick = () => {
  $("wallet-dlg").close();
  $("plus-price").textContent = `${money(cfg.plusCents)} a month. Cancel here any time.`;
  $("plus-share").textContent = `${cfg.fundSharePct}% of what's left after card fees and tax goes into the drivers' tip fund`;
  $("plus-go").textContent = plus ? "You have Plus" : "Get Plus";
  $("plus-go").disabled = !!plus || !cfg.plusOnSale;
  $("plus-cancel").hidden = !plus;
  $("plus-note").textContent = plus || cfg.plusOnSale ? "" : "Plus isn't on sale yet.";
  $("plus-dlg").showModal();
};
$("plus-go").onclick = async () => {
  $("plus-go").disabled = true;
  try { location.assign((await api("plus", {})).url); } catch (err) { $("plus-note").textContent = err.message; $("plus-go").disabled = false; }
};
$("plus-cancel").onclick = async () => {
  try { await api("plus/cancel", {}); $("plus-note").textContent = "Cancelled. You won't be charged again, and Plus lasts until the end of the month you've paid for."; $("plus-cancel").hidden = true; }
  catch (err) { $("plus-note").textContent = err.message; }
};
if (new URLSearchParams(location.search).has("plus")) { history.replaceState(null, "", "/"); toast("Thanks for joining. Plus turns on as soon as Stripe confirms the payment."); }
$("wallet").onclick = async () => { if (!cfg.user) return openAuth(); await balance(); $("wallet-dlg").showModal(); };
$("cashout").onclick = async () => {
  if (!earn.payoutReady) return location.assign("/api/payouts/onboard");
  $("cashout").disabled = true;
  try { const p = await api("payouts", {}); toast(`${money(p.cents)} sent for review.`); } catch (err) { toast(err.message); }
  balance();
};
balance().then(() => { if (new URLSearchParams(location.search).has("wallet") && cfg.user) { history.replaceState(null, "", "/"); $("wallet").click(); } });

// ---- Search + directions (Mapbox) ----
let route = null, routeLine = null, dest = null, routing = false, lastRouted = 0;
if (cfg.mapboxToken) $("search").hidden = false;
$("search").onsubmit = async (e) => {
  e.preventDefault();
  const query = $("q").value.trim();
  if (!query) return;
  const u = new URL("https://api.mapbox.com/search/geocode/v6/forward");
  u.search = new URLSearchParams({ q: query, limit: 5, access_token: cfg.mapboxToken, ...(me && { proximity: `${me.lng},${me.lat}` }) });
  try {
    const res = await fetch(u);
    if (!res.ok) throw 0;
    const { features } = await res.json();
    if (!features.length) return toast("No places found. Try adding a city.");
    $("results").replaceChildren(...features.map((f) => {
      const li = document.createElement("li"), b = text("button", f.properties.name);
      b.type = "button"; b.append(text("small", f.properties.place_formatted || ""));
      b.onclick = () => { $("results").hidden = true; $("q").value = f.properties.name; $("q").blur(); dest = f.geometry.coordinates; go(true); };
      li.append(b); return li;
    }));
    $("results").hidden = false;
  } catch { toast("Search isn't working right now."); }
};
$("q").oninput = () => ($("results").hidden = true);

async function go(fit) {
  if (!me) return toast("We don't have your location yet.");
  if (routing) return;
  routing = true; lastRouted = Date.now();
  const wanted = dest;
  try {
    const res = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${me.lng},${me.lat};${dest.join(",")}?` +
      new URLSearchParams({ geometries: "geojson", overview: "full", steps: "true", access_token: cfg.mapboxToken }));
    const found = (await res.json()).routes?.[0];
    if (!found) throw 0;
    if (dest !== wanted) return;
    route = found;
    const line = route.geometry.coordinates.map(([x, y]) => [y, x]);
    routeLine?.remove();
    routeLine = L.featureGroup([L.polyline(line, { color: "#1d2226", weight: 11 }), L.polyline(line, { color: "#ffc21a", weight: 6 })]).addTo(map);
    route.line = line;
    if (fit) { follow = false; map.fitBounds(routeLine.getBounds(), { padding: [70, 130] }); }
    $("route-steps").replaceChildren(...route.legs[0].steps.map((s) => text("li", `${s.maneuver.instruction} (${dist(s.distance)})`)));
    $("route").hidden = false;
    navigator.wakeLock?.request("screen").then((w) => { wakeLock = w; }, () => {});
    await refresh(); trackRoute();
  } catch { toast("Couldn't find a driving route there."); } finally { routing = false; }
}
/** Update time left and hazards ahead; re-route when the driver leaves the line. */
function trackRoute() {
  if (!route) return;
  const at = (p) => route.line.reduce((best, q, i) => { const d = map.distance(p, q); return d < best.d ? { d, i } : best; }, { d: Infinity, i: 0 });
  const here = at([me.lat, me.lng]);
  let total = 0, left = 0;
  for (let i = 1; i < route.line.length; i++) { const d = map.distance(route.line[i - 1], route.line[i]); total += d; if (i > here.i) left += d; }
  const ahead = reports.filter((r) => { const n = at([r.lat, r.lng]); return n.d < 120 && n.i >= here.i; }).length;
  const mins = Math.max(1, Math.round((route.duration * left) / (total || 1) / 60));
  $("route-eta").textContent = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
  $("route-info").textContent = `${dist(left)}, ${ahead ? `${ahead} ${ahead === 1 ? "report" : "reports"} ahead` : "nothing reported ahead"}`;
  if (left < 40) { toast("You've arrived."); return endRoute(); }
  if (here.d > 300 && Date.now() - lastRouted > 20000) go(false);
}
function endRoute() { route = dest = null; routeLine?.remove(); $("route").hidden = $("route-steps").hidden = true; $("q").value = ""; wakeLock?.release(); wakeLock = null; follow = true; }
$("route-end").onclick = endRoute;
$("route-steps-btn").onclick = () => ($("route-steps").hidden = !$("route-steps").hidden);

// ---- Start last, once everything above exists ----
if (cfg.demo) {
  moved({ lat: 40, lng: -83, accuracy: 10, speed: 0 });
  map.on("click", (e) => moved({ lat: e.latlng.lat, lng: e.latlng.lng, accuracy: 10, speed: 0 }));
} else if (navigator.geolocation) {
  navigator.geolocation.watchPosition(
    ({ coords: c }) => moved({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, speed: c.speed || 0 }),
    (e) => { if (!me) toast(e.code === 1 ? "Allow location access to see and report what's near you." : "Looking for GPS signal…"); },
    { enableHighAccuracy: true, maximumAge: 2000 });
}
