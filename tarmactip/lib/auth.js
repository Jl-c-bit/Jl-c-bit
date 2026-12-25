import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(scryptCb);

export const sha = (s) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(pw, salt, 32)).toString("hex")}`;
}

const DUMMY = `${"00".repeat(16)}:${"00".repeat(32)}`;
/** Does the same work when the account doesn't exist, so timing reveals nothing. */
export async function checkPassword(pw, stored) {
  const [salt, hash] = (stored || DUMMY).split(":").map((h) => Buffer.from(h, "hex"));
  return timingSafeEqual(await scrypt(pw, salt, 32), hash) && !!stored;
}

export const safeEqual = (a, b) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

/** Small fixed-window limiter, kept in memory. */
export function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const t = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.until < t) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < t) return hits.set(key, { n: 1, until: t + windowMs }), true;
    return ++h.n <= max;
  };
}
