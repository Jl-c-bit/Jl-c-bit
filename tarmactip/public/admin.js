const $ = (id) => document.getElementById(id);
const call = async (path, method = "GET") => {
  const r = await fetch(`/api/admin/${path}`, { method, headers: { Authorization: `Bearer ${$("t").value}` } });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
};
const el = (tag, s) => Object.assign(document.createElement(tag), { textContent: s });
const { currency } = await (await fetch("/api/config")).json();
const money = (c) => new Intl.NumberFormat(undefined, { style: "currency", currency }).format(c / 100);
async function load() {
  try {
    const { payouts } = await call("payouts");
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
