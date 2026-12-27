import crypto from 'node:crypto';
import { googleConfig } from '../../config/google.config.js';
const COOKIE = 'dp_sid';
const sign = (value) => crypto.createHmac('sha256', googleConfig.sessionSecret).update(value).digest('base64url');
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim()); }
  return null;
}
function verify(raw) {
  if (!raw) return null;
  const [sid, sig] = raw.split('.');
  if (!sid || !sig) return null;
  const expected = Buffer.from(sign(sid)), actual = Buffer.from(sig);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual) ? sid : null;
}
/** Anonymous per-browser session id in a signed, httpOnly cookie. Tokens are stored server-side under this id only. */
export function getSessionId(req, res, { create = true } = {}) {
  const existing = verify(readCookie(req, COOKIE));
  if (existing || !create) return existing;
  const sid = crypto.randomBytes(24).toString('base64url');
  res.cookie?.(COOKIE, `${sid}.${sign(sid)}`, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 90 * 24 * 3600 * 1000, path: '/' });
  return sid;
}
