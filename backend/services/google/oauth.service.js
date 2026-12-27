import crypto from 'node:crypto';
import pkg from '@googleapis/sheets';
import { googleConfig } from '../../config/google.config.js';
import { tokenStore } from './token-store.js';
const { auth } = pkg;
const STATE_TTL_MS = 10 * 60 * 1000, pending = new Map();

export class GoogleAuthError extends Error { constructor(message, status = 401, code = 'GOOGLE_AUTH_REQUIRED') { super(message); this.status = status; this.code = code; } }
const newClient = () => new auth.OAuth2(googleConfig.clientId, googleConfig.clientSecret, googleConfig.redirectUri);

export function authUrl(sid) {
  if (!googleConfig.configured) throw new GoogleAuthError('Google Sheets export is not configured on this server.', 501, 'GOOGLE_NOT_CONFIGURED');
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > STATE_TTL_MS) pending.delete(k);
  const state = crypto.randomBytes(24).toString('base64url');
  pending.set(state, { sid, at: now });
  return newClient().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: googleConfig.scopes, state, include_granted_scopes: true });
}

/** Completes the OAuth redirect: validates state against the session, exchanges the code, stores tokens server-side. */
export async function handleCallback(sid, { code, state, error }) {
  const entry = pending.get(String(state || ''));
  pending.delete(String(state || ''));
  if (!entry || entry.sid !== sid || Date.now() - entry.at > STATE_TTL_MS) throw new GoogleAuthError('The sign-in request expired or did not start here. Please try connecting again.', 400, 'GOOGLE_BAD_STATE');
  if (error) throw new GoogleAuthError(error === 'access_denied' ? 'Google access was not granted.' : `Google sign-in failed (${error}).`, 400, 'GOOGLE_DENIED');
  if (!code) throw new GoogleAuthError('Google did not return an authorization code.', 400, 'GOOGLE_BAD_CALLBACK');
  const client = newClient();
  let tokens;
  try { ({ tokens } = await client.getToken(String(code))); }
  catch (e) { throw new GoogleAuthError('Could not complete Google sign-in. Please try again.', 502, 'GOOGLE_TOKEN_EXCHANGE'); }
  let email = '';
  try { if (tokens.id_token) email = (await client.verifyIdToken({ idToken: tokens.id_token, audience: googleConfig.clientId })).getPayload()?.email || ''; } catch { /* email is cosmetic */ }
  const previous = tokenStore.get(sid);
  const refresh = tokens.refresh_token || previous?.refresh_token;
  if (!refresh) throw new GoogleAuthError('Google did not issue offline access. Remove DataPilot from your Google account permissions and connect again.', 400, 'GOOGLE_NO_REFRESH');
  tokenStore.set(sid, { refresh_token: refresh, access_token: tokens.access_token, expiry_date: tokens.expiry_date, scope: tokens.scope, email });
  return { email };
}

export function status(sid) {
  const t = sid ? tokenStore.get(sid) : null;
  return { configured: googleConfig.configured, connected: Boolean(t?.refresh_token), email: t?.email || null, persistent: tokenStore.persistent };
}

/** OAuth client carrying this session's credentials; refreshed tokens are written back to the server-side store. */
export function clientFor(sid) {
  const t = sid ? tokenStore.get(sid) : null;
  if (!googleConfig.configured) throw new GoogleAuthError('Google Sheets export is not configured on this server.', 501, 'GOOGLE_NOT_CONFIGURED');
  if (!t?.refresh_token) throw new GoogleAuthError('Connect your Google account to export to Google Sheets.');
  const client = newClient();
  client.setCredentials({ refresh_token: t.refresh_token, access_token: t.access_token, expiry_date: t.expiry_date });
  client.on('tokens', (next) => tokenStore.set(sid, { access_token: next.access_token, expiry_date: next.expiry_date, ...(next.refresh_token ? { refresh_token: next.refresh_token } : {}) }));
  return client;
}

export async function disconnect(sid) {
  const t = sid ? tokenStore.get(sid) : null;
  if (!t) return;
  tokenStore.delete(sid);
  try { await newClient().revokeToken(t.refresh_token || t.access_token); } catch { /* already revoked or offline: local tokens are gone either way */ }
}
