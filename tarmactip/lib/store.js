// Database + every rule that decides who gets paid.
import { DatabaseSync } from "node:sqlite";
import { distanceM, validPoint } from "./geo.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** An error whose message is safe to show to the user. */
export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL,
  stripe_account TEXT, banned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
  last_lat REAL, last_lng REAL, last_at INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), type TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, ip TEXT NOT NULL, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
);
CREATE INDEX IF NOT EXISTS reports_live ON reports(expires_at, lat);
CREATE TABLE IF NOT EXISTS votes (
  report_id INTEGER NOT NULL REFERENCES reports(id), user_id INTEGER NOT NULL REFERENCES users(id),
  there INTEGER NOT NULL, counts INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (report_id, user_id)
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), cents INTEGER NOT NULL,
  kind TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, available_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id);
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), cents INTEGER NOT NULL,
  status TEXT NOT NULL, transfer_id TEXT, note TEXT, created_at INTEGER NOT NULL
);
-- Every cent in or out of the tip fund. gross/fees are kept so the split can be audited.
CREATE TABLE IF NOT EXISTS fund (
  id INTEGER PRIMARY KEY, cents INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL UNIQUE,
  gross INTEGER NOT NULL DEFAULT 0, owner INTEGER NOT NULL DEFAULT 0, user_id INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sponsors (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, blurb TEXT NOT NULL, url TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, ends_at INTEGER NOT NULL
);`;

// Columns added after the first release: [table, column, definition]
const ADDED = [
  ["reports", "tip_cents", "INTEGER NOT NULL DEFAULT 0"], // promised to the reporter
  ["reports", "reserved", "INTEGER NOT NULL DEFAULT 0"], // fund money held for that promise
  ["users", "plus_until", "INTEGER NOT NULL DEFAULT 0"],
  ["users", "stripe_sub", "TEXT"],
];

export function createStore(cfg, now = Date.now) {
  const db = new DatabaseSync(cfg.dbPath);
  db.exec(SCHEMA);
  for (const [table, col, def] of ADDED)
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  const cache = new Map();
  const q = (sql) => cache.get(sql) ?? (cache.set(sql, db.prepare(sql)), cache.get(sql));
  // node:sqlite is synchronous, so nothing can interleave inside a transaction.
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };

  const user = (id) => q("SELECT * FROM users WHERE id = ?").get(id);
  const dayStart = () => Math.floor(now() / DAY) * DAY;

  /** Reject imprecise or physically impossible positions, then remember this one. */
  function checkPosition(userId, pos) {
    if (!validPoint(pos)) throw new UserError(400, "We need your location to do that.");
    if (!Number.isFinite(pos.accuracy) || pos.accuracy < 0 || pos.accuracy > cfg.maxAccuracyM)
      throw new UserError(422, "Your GPS signal is too weak right now. Try again in a moment.");
    const u = user(userId);
    if (!u || u.banned) throw new UserError(403, "This account can't send reports.");
    if (u.last_at && !cfg.demo) {
      const metres = distanceM({ lat: u.last_lat, lng: u.last_lng }, pos);
      const hours = Math.max(now() - u.last_at, 1000) / HOUR;
      // 300 m slack absorbs normal GPS jitter.
      if (metres > 300 && (metres - 300) / 1000 / hours > cfg.maxSpeedKmh)
        throw new UserError(422, "Your location jumped too far too quickly. Try again later.");
    }
    q("UPDATE users SET last_lat = ?, last_lng = ?, last_at = ? WHERE id = ?").run(pos.lat, pos.lng, now(), userId);
  }

  const withFees = (cents) => Math.ceil((cents * (100 + cfg.payoutFeePct)) / 100);

  /** Money in the fund that isn't already promised to someone. */
  function fundFree() {
    const total = q("SELECT COALESCE(SUM(cents),0) c FROM fund").get().c;
    const held = q("SELECT COALESCE(SUM(reserved),0) c FROM reports WHERE status = 'pending' AND expires_at > ?").get(now()).c;
    return total - held;
  }

  const promisedToday = (userId) =>
    q(`SELECT COALESCE(SUM(tip_cents),0) c FROM reports WHERE created_at >= ? AND (?2 IS NULL OR user_id = ?2)
      AND (status = 'confirmed' OR (status = 'pending' AND expires_at > ?3))`).get(dayStart(), userId ?? null, now()).c;

  /**
   * What a report of this type would earn right now: the full tip or nothing.
   * Decided BEFORE the driver reports, so the amount shown is the amount kept for them.
   */
  function offer(type, userId) {
    const { cents } = cfg.types[type];
    const reserve = withFees(cents + cfg.confirmCents * cfg.confirmationsNeeded);
    if (fundFree() < reserve) return { cents: 0, reserve: 0, why: "fund" };
    if (promisedToday() + cents > cfg.globalDailyBudgetCents) return { cents: 0, reserve: 0, why: "today" };
    if (userId && promisedToday(userId) + cents > cfg.userDailyCapCents) return { cents: 0, reserve: 0, why: "you" };
    return { cents, reserve };
  }

  const credit = (userId, cents, kind, ref) =>
    q("INSERT INTO ledger (user_id, cents, kind, ref, created_at, available_at) VALUES (?,?,?,?,?,?)")
      .run(userId, cents, kind, ref, now(), now() + cfg.holdHours * HOUR);

  /** Pay a confirmed report out of its own reservation. */
  function payReport(report, voters) {
    if (!report.tip_cents) return;
    credit(report.user_id, report.tip_cents, "report", `report:${report.id}`);
    let paid = report.tip_cents;
    if (cfg.confirmCents)
      for (const v of voters.slice(0, cfg.confirmationsNeeded)) {
        credit(v.user_id, cfg.confirmCents, "confirm", `confirm:${report.id}:${v.user_id}`);
        paid += cfg.confirmCents;
      }
    q("INSERT INTO fund (cents, kind, ref, created_at) VALUES (?,'tips',?,?)").run(-withFees(paid), `tips:${report.id}`, now());
  }

  /** Split income: card fees and GST off the top, then the drivers' share into the fund. */
  function addIncome({ gross, kind, ref, userId = null }) {
    const fees = Math.ceil((gross * cfg.cardFeePct) / 100) + cfg.cardFeeCents;
    const gst = cfg.gstRegistered ? Math.ceil(gross / 11) : 0;
    const net = Math.max(0, gross - fees - gst);
    const toFund = Math.floor((net * cfg.fundSharePct) / 100);
    return q("INSERT OR IGNORE INTO fund (cents, kind, ref, gross, owner, user_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(toFund, kind, ref, gross, net - toFund, userId, now()).changes > 0;
  }

  /** Does this vote count towards PAYING the reporter? (It always counts on the map.) */
  function isIndependent(report, voterId, ip) {
    if (ip === report.ip) return 0;
    const recent = q(`SELECT COUNT(*) c FROM votes v JOIN reports r ON r.id = v.report_id
      WHERE v.user_id = ? AND r.user_id = ? AND v.there = 1 AND v.counts = 1 AND v.created_at > ?`)
      .get(voterId, report.user_id, now() - 7 * DAY).c;
    return recent < cfg.pairLimitPerWeek ? 1 : 0;
  }

  function applyVote(report, voterId, there, ip) {
    if (report.user_id === voterId) throw new UserError(409, "You can't vote on your own report.");
    if (q("SELECT 1 FROM votes WHERE report_id = ? AND user_id = ?").get(report.id, voterId))
      throw new UserError(409, "You already voted on this one.");
    const counts = isIndependent(report, voterId, ip);
    q("INSERT INTO votes VALUES (?,?,?,?,?)").run(report.id, voterId, there ? 1 : 0, counts, now());

    const votes = q("SELECT * FROM votes WHERE report_id = ?").all(report.id);
    const gone = votes.filter((v) => !v.there).length;
    const yes = votes.filter((v) => v.there);
    const paying = yes.filter((v) => v.counts);
    if (!there && gone >= 2 && gone >= yes.length) {
      q("UPDATE reports SET expires_at = ?, status = CASE status WHEN 'pending' THEN 'rejected' ELSE status END WHERE id = ?")
        .run(now(), report.id);
      return;
    }
    if (!there) return;
    // Each fresh sighting keeps the marker alive for another full lifetime.
    q("UPDATE reports SET expires_at = ? WHERE id = ?").run(now() + cfg.types[report.type].ttlMin * MIN, report.id);
    if (report.status === "pending" && paying.length >= cfg.confirmationsNeeded && paying.length > gone) {
      q("UPDATE reports SET status = 'confirmed' WHERE id = ?").run(report.id);
      payReport(report, paying);
    }
  }

  const live = (id) => {
    const r = q("SELECT * FROM reports WHERE id = ? AND expires_at > ?").get(id, now());
    return r && cfg.types[r.type] ? r : undefined;
  };

  function shape(r, viewerId) {
    const v = q("SELECT COALESCE(SUM(there),0) yes, COUNT(*) n FROM votes WHERE report_id = ?").get(r.id);
    const voted = viewerId ? !!q("SELECT 1 FROM votes WHERE report_id = ? AND user_id = ?").get(r.id, viewerId) : false;
    // Never expose who reported it.
    return { id: r.id, type: r.type, lat: r.lat, lng: r.lng, createdAt: r.created_at, confirms: v.yes,
      confirmed: r.status === "confirmed", mine: r.user_id === viewerId, voted,
      ...(r.user_id === viewerId && { tip: r.tip_cents }) };
  }

  function near(lat, lng, radiusM, type) {
    const dLat = radiusM / 111_000;
    return q("SELECT * FROM reports WHERE expires_at > ? AND lat BETWEEN ? AND ? ORDER BY id DESC")
      .all(now(), lat - dLat, lat + dLat)
      .filter((r) => cfg.types[r.type] && (!type || r.type === type) && distanceM(r, { lat, lng }) <= radiusM);
  }

  function balance(userId) {
    const r = q(`SELECT COALESCE(SUM(cents),0) total,
      COALESCE(SUM(CASE WHEN available_at <= ? THEN cents ELSE 0 END),0) available FROM ledger WHERE user_id = ?`).get(now(), userId);
    return { available: r.available, onHold: r.total - r.available };
  }

  return {
    db, user, balance, fundFree,
    addIncome: (x) => tx(() => addIncome(x)),
    offers: (userId) => Object.fromEntries(Object.keys(cfg.types).map((t) => { const { cents, why } = offer(t, userId); return [t, { cents, why }]; })),
    fundStats: () => ({
      free: Math.max(0, fundFree()),
      paidToDrivers: q("SELECT COALESCE(SUM(cents),0) c FROM ledger WHERE kind IN ('report','confirm')").get().c,
    }),
    /** Owner's view. `owner` is your share before tax, hosting and other costs. */
    finance: () => ({
      ...q("SELECT COALESCE(SUM(gross),0) gross, COALESCE(SUM(owner),0) owner, COALESCE(SUM(cents),0) fund FROM fund").get(),
      free: fundFree(),
      members: q("SELECT COUNT(*) c FROM users WHERE plus_until > ?").get(now()).c,
      owedToDrivers: q("SELECT COALESCE(SUM(cents),0) c FROM ledger").get().c + q("SELECT COALESCE(SUM(cents),0) c FROM payouts WHERE status IN ('review','sending')").get().c,
    }),

    /** A membership payment. Safe to receive twice: the invoice id is unique. */
    memberPaid(userId, invoiceId, gross, until, subId) {
      return tx(() => {
        if (!addIncome({ gross, kind: "membership", ref: `invoice:${invoiceId}`, userId })) return false;
        q("UPDATE users SET plus_until = MAX(plus_until, ?), stripe_sub = ? WHERE id = ?").run(until, subId, userId);
        return true;
      });
    },
    /**
     * Money went back to a member (refund or chargeback): take the same share back out.
     * `refunded` is the running total, so repeats and partial refunds both work.
     */
    memberRefunded(invoiceId, refunded) {
      return tx(() => {
        const paid = q("SELECT * FROM fund WHERE ref = ?").get(`invoice:${invoiceId}`);
        if (!paid || !paid.gross) return false;
        const back = q("SELECT COALESCE(SUM(gross),0) g, COALESCE(SUM(cents),0) c, COALESCE(SUM(owner),0) o FROM fund WHERE ref LIKE ?").get(`refund:${invoiceId}:%`);
        const total = Math.min(refunded, paid.gross);
        if (total <= -back.g) return false;
        // Card fees aren't returned on a refund, so your share absorbs them.
        const cents = -Math.ceil((paid.cents * total) / paid.gross) - back.c;
        const gross = -total - back.g;
        q("INSERT INTO fund (cents, kind, ref, gross, owner, user_id, created_at) VALUES (?,'refund',?,?,?,?,?)")
          .run(cents, `refund:${invoiceId}:${total}`, gross, gross - cents, paid.user_id, now());
        if (total === paid.gross) q("UPDATE users SET plus_until = 0 WHERE id = ?").run(paid.user_id);
        return true;
      });
    },
    addSponsor({ name, blurb, url, lat, lng, days, paidCents, ref }) {
      return tx(() => {
        if (!addIncome({ gross: paidCents, kind: "sponsor", ref: `sponsor:${ref}` })) throw new UserError(409, "That payment reference was already used.");
        return Number(q("INSERT INTO sponsors (name, blurb, url, lat, lng, ends_at) VALUES (?,?,?,?,?,?)").run(name, blurb, url, lat, lng, now() + days * DAY).lastInsertRowid);
      });
    },
    sponsorsNear: (p, radiusM) => q("SELECT id, name, blurb, url, lat, lng FROM sponsors WHERE ends_at > ?").all(now()).filter((s) => distanceM(s, p) <= radiusM).slice(0, 20),
    createUser(email, pass) {
      if (q("SELECT 1 FROM users WHERE email = ?").get(email)) throw new UserError(409, "That email already has an account.");
      return Number(q("INSERT INTO users (email, pass, created_at) VALUES (?,?,?)").run(email, pass, now()).lastInsertRowid);
    },
    userByEmail: (email) => q("SELECT * FROM users WHERE email = ?").get(email),
    setStripeAccount: (id, acct) => q("UPDATE users SET stripe_account = ? WHERE id = ?").run(acct, id),
    ban: (id) => q("UPDATE users SET banned = 1 WHERE id = ?").run(id).changes > 0,

    addSession: (hash, userId, ttl) => q("INSERT INTO sessions VALUES (?,?,?)").run(hash, userId, now() + ttl),
    sessionUser: (hash) => q("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires_at > ?").get(hash, now()),
    dropSession: (hash) => q("DELETE FROM sessions WHERE hash = ?").run(hash),

    listNear: (p, radiusM, viewerId) => near(p.lat, p.lng, radiusM).slice(0, 300).map((r) => shape(r, viewerId)),

    report(userId, type, pos, ip) {
      if (!Object.hasOwn(cfg.types, String(type))) throw new UserError(400, "Unknown report type.");
      return tx(() => {
        checkPosition(userId, pos);
        const dup = near(pos.lat, pos.lng, cfg.duplicateRadiusM, type)[0];
        if (dup) {
          // Someone got here first: treat this as a confirmation, not a second bounty.
          if (dup.user_id !== userId && !q("SELECT 1 FROM votes WHERE report_id = ? AND user_id = ?").get(dup.id, userId))
            applyVote(dup, userId, true, ip);
          return { duplicate: true, report: shape(live(dup.id), userId) };
        }
        if (q("SELECT COUNT(*) c FROM reports WHERE user_id = ? AND created_at > ?").get(userId, now() - HOUR).c >= cfg.reportsPerHour)
          throw new UserError(429, "That's a lot of reports in an hour. Take a break and try later.");
        const tip = offer(type, userId);
        const id = Number(q("INSERT INTO reports (user_id, type, lat, lng, ip, created_at, expires_at, tip_cents, reserved) VALUES (?,?,?,?,?,?,?,?,?)")
          .run(userId, type, pos.lat, pos.lng, ip, now(), now() + cfg.types[type].ttlMin * MIN, tip.cents, tip.reserve).lastInsertRowid);
        return { duplicate: false, report: shape(live(id), userId) };
      });
    },

    vote(userId, reportId, there, pos, ip) {
      return tx(() => {
        const r = live(reportId);
        if (!r) throw new UserError(404, "That report has already cleared.");
        checkPosition(userId, pos);
        if (distanceM(r, pos) > cfg.voteRadiusM) throw new UserError(422, "You need to be near it to vote.");
        applyVote(r, userId, there, ip);
        const after = live(reportId);
        return after ? shape(after, userId) : null;
      });
    },

    earnings(userId) {
      return {
        ...balance(userId),
        pendingReports: q("SELECT COUNT(*) c FROM reports WHERE user_id = ? AND status = 'pending' AND expires_at > ?").get(userId, now()).c,
        history: q("SELECT cents, kind, created_at createdAt FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 30").all(userId),
        payouts: q("SELECT id, cents, status, created_at createdAt FROM payouts WHERE user_id = ? ORDER BY id DESC LIMIT 10").all(userId),
      };
    },

    /** Moves the whole available balance into a payout that waits for admin approval. */
    requestPayout(userId) {
      return tx(() => {
        const u = user(userId);
        if (u.banned) throw new UserError(403, "This account can't cash out.");
        const { available } = balance(userId);
        if (available < cfg.minCashoutCents) throw new UserError(422, "You haven't reached the cash-out minimum yet.");
        const id = Number(q("INSERT INTO payouts (user_id, cents, status, created_at) VALUES (?,?,'review',?)").run(userId, available, now()).lastInsertRowid);
        q("INSERT INTO ledger (user_id, cents, kind, ref, created_at, available_at) VALUES (?,?,'payout',?,?,?)")
          .run(userId, -available, `payout:${id}`, now(), now());
        return { id, cents: available, status: "review" };
      });
    },
    payout: (id) => q("SELECT p.*, u.stripe_account, u.banned FROM payouts p JOIN users u ON u.id = p.user_id WHERE p.id = ?").get(id),
    openPayouts: () => q(`SELECT p.id, p.user_id userId, u.email, u.banned, p.cents, p.status, p.note, p.created_at createdAt,
      (SELECT COUNT(*) FROM reports r WHERE r.user_id = u.id AND r.status = 'confirmed') confirmed,
      (SELECT COUNT(*) FROM reports r WHERE r.user_id = u.id AND r.status = 'rejected') rejected,
      (SELECT COUNT(DISTINCT v.user_id) FROM votes v JOIN reports r ON r.id = v.report_id WHERE r.user_id = u.id AND v.there = 1) distinctConfirmers
      FROM payouts p JOIN users u ON u.id = p.user_id WHERE p.status IN ('review','sending') ORDER BY p.id`).all(),
    /** Conditional update: only one caller can win a given transition. */
    movePayout: (id, from, to, extra = {}) =>
      q("UPDATE payouts SET status = ?, transfer_id = COALESCE(?, transfer_id), note = ? WHERE id = ? AND status = ?")
        .run(to, extra.transferId ?? null, extra.note ?? null, id, from).changes > 0,
    /** Rejected or failed: put the money back on the driver's balance, exactly once. */
    refundPayout(id, from, to, note) {
      return tx(() => {
        if (!this.movePayout(id, from, to, { note })) return false;
        const p = this.payout(id);
        q("INSERT INTO ledger (user_id, cents, kind, ref, created_at, available_at) VALUES (?,?,'payout_returned',?,?,?)")
          .run(p.user_id, p.cents, `payout_returned:${id}`, now(), now());
        return true;
      });
    },
  };
}
