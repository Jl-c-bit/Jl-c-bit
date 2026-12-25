const $ = (id) => document.getElementById(id);
const call = async (path, method = "GET", body) => {
  const r = await fetch(`/api/admin/${path}`, { method, headers: { Authorization: `Bearer ${$("t").value}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
};
const el = (tag, s) => Object.assign(document.createElement(tag), { textContent: s });
const { currency } = await (await fetch("/api/config")).json();
const money = (c) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(c / 100);
async function load() {
  try {
    const [{ payouts }, f] = await Promise.all([call("payouts"), call("finance")]);
    $("fin").hidden = false;
    $("fin-list").replaceChildren(...[
      `Income received: ${money(f.gross)}`,
      `Your share: ${money(f.owner)}, before hosting, income tax and dispute fees`,
      `Tip fund: ${money(f.fund)}, of which ${money(f.free)} isn't promised yet`,
      `Owed to drivers: ${money(f.owedToDrivers)}`,
      `Keep at least ${money(Math.max(0, f.fund) + f.owedToDrivers)} in Stripe. That money is the drivers', not yours.`,
      `Plus members: ${f.members}`,
    ].map((s) => el("li", s)));
    $("list").replaceChildren(...payouts.map((p) => {
      const a = document.createElement("article");
      a.append(el("h2", `${money(p.cents)} to ${p.email}${p.banned ? " (banned)" : ""}`),
        el("p", `${p.confirmed} reports confirmed by ${p.distinctConfirmers} different drivers, ${p.rejected} rejected. Status: ${p.status}.${p.note ? ` ${p.note}` : ""}`));
      const act = (label, path, sure) => {
        const b = el("button", label);
        b.onclick = async () => { if (!confirm(sure)) return; b.disabled = true; $("msg").textContent = ""; let m = `${label}: done.`; try { await call(path, "POST"); } catch (e) { m = e.message; } await load(); $("msg").textContent = m; };
        a.append(b);
      };
      act("Approve", `payouts/${p.id}/approve`, `Send ${money(p.cents)} to ${p.email}?`);
      if (p.status === "review") act("Reject", `payouts/${p.id}/reject`, "Return this money to the driver's balance?");
      act("Ban driver", `users/${p.userId}/ban`, `Ban ${p.email}?`);
      return a;
    }));
    $("msg").textContent = payouts.length ? "" : "Nothing to review.";
  } catch (e) { $("msg").textContent = e.message; }
}
$("f").onsubmit = (e) => { e.preventDefault(); load(); };
$("sp").onsubmit = async (e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(e.target));
  try {
    await call("sponsors", "POST", { ...v, paidCents: Math.round(v.paid * 100) });
    e.target.reset(); await load(); $("msg").textContent = "Sponsor added.";
  } catch (err) { $("msg").textContent = err.message; }
};
