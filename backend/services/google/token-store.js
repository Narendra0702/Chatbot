import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { googleConfig } from '../../config/google.config.js';

function loadKey(raw) {
  if (!raw) return null;
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64).');
  return key;
}
export const encrypt = (key, plain) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(plain, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64'); };
export const decrypt = (key, blob) => { const buf = Buffer.from(blob, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28)); return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'); };

/** Server-side token vault keyed by session id. Memory-only unless an encryption key is configured, then encrypted at rest. */
export function createTokenStore({ key = googleConfig.tokenEncryptionKey, file = googleConfig.tokenFile } = {}) {
  const aes = loadKey(key), map = new Map();
  if (aes && fs.existsSync(file)) {
    try { for (const [sid, value] of Object.entries(JSON.parse(decrypt(aes, fs.readFileSync(file, 'utf8'))))) map.set(sid, value); }
    catch { console.warn('Stored Google tokens could not be decrypted; starting with an empty token store.'); }
  }
  const persist = () => {
    if (!aes) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, encrypt(aes, JSON.stringify(Object.fromEntries(map))), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    persistent: Boolean(aes),
    get: (sid) => map.get(sid) || null,
    set(sid, tokens) { map.set(sid, { ...(map.get(sid) || {}), ...tokens }); persist(); },
    delete(sid) { map.delete(sid); persist(); }
  };
}
export const tokenStore = createTokenStore();
