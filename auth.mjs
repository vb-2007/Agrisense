// -----------------------------------------------------------------------
// auth.mjs — password hashing + session tokens.
//
// Sessions are stateless, HMAC-signed tokens (payload + expiry, signed
// with SESSION_SECRET) rather than a database-backed sessions table —
// one less table to manage, and verification needs no DB round-trip.
// Conceptually the same idea as a JWT, just hand-rolled with Node's
// built-in crypto module instead of adding a dependency for it.
//
// SESSION_SECRET is optional in local dev (falls back to an insecure
// default, logged loudly) but MUST be set to a real random value in
// production — anyone who knows the secret can mint a valid session for
// any farmer_id, including role: "officer".
// -----------------------------------------------------------------------
import crypto from "crypto";
import bcrypt from "bcryptjs";

const SESSION_SECRET = process.env.SESSION_SECRET || "dev-insecure-secret-change-me-before-deploying";
if (!process.env.SESSION_SECRET) {
  console.log("  -> [auth] SESSION_SECRET not set — using an INSECURE default. Set a real random value before real users sign up.");
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export async function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password, hash) {
  if (!hash) return false;
  return bcrypt.compare(password, hash);
}

function sign(payloadB64) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(payloadB64).digest("base64url");
}

// payload should be a small plain object, e.g. { farmerId, role }.
export function signSession(payload) {
  const body = { ...payload, exp: Date.now() + SESSION_TTL_MS };
  const payloadB64 = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${payloadB64}.${sign(payloadB64)}`;
}

// Returns the payload object if the token is valid and unexpired, else null.
export function verifySession(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payloadB64, sigB64] = token.split(".");
  if (!payloadB64 || !sigB64) return null;
  const expected = sign(payloadB64);
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString());
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function getBearerToken(req) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer (.+)$/);
  return match ? match[1] : null;
}
