import { Router } from 'express';
import crypto from 'node:crypto';
import { store } from '../controllers/upload.controller.js';
import { resultSets } from '../services/resultsets.singleton.js';
import { parseGridParams } from '../services/results.service.js';
import { buildTables } from '../services/export.service.js';
import { getSessionId } from '../services/google/session.js';
import { authUrl, handleCallback, status, clientFor, disconnect, GoogleAuthError } from '../services/google/oauth.service.js';
import { exportTables } from '../services/google/sheets-export.service.js';
const router = Router();
const running = new Set();
const fail = (res, e) => res.status(e.status || 500).json({ error: e.message, code: e.code || 'ERROR', ...(e.partialUrl ? { partialUrl: e.partialUrl } : {}) });

router.get('/google/status', (req, res) => { res.set('Cache-Control', 'no-store').json(status(getSessionId(req, res, { create: false }))); });

router.get('/google/auth-url', (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ url: authUrl(getSessionId(req, res)) }); } catch (e) { fail(res, e); }
});

// OAuth redirect target. Returns a tiny page that tells the opener window to refresh its status; no tokens ever reach the browser.
router.get('/google/callback', async (req, res) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  let ok = false, message = '';
  try { await handleCallback(getSessionId(req, res, { create: false }), req.query); ok = true; message = 'Google account connected. You can close this window.'; }
  catch (e) { message = e instanceof GoogleAuthError ? e.message : 'Google sign-in failed. Please try again.'; }
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.set({ 'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'`, 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' });
  res.send(`<!doctype html><meta charset="utf-8"><title>DataPilot · Google</title><body style="font:15px system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#1b2940"><p>${esc(message)}</p><script nonce="${nonce}">try{window.opener&&window.opener.postMessage({type:'datapilot-google-auth',ok:${ok}},window.location.origin)}catch(e){}${ok ? 'setTimeout(function(){window.close()},600)' : ''}</script></body>`);
});

router.post('/google/disconnect', async (req, res) => { await disconnect(getSessionId(req, res, { create: false })); res.json({ ...status(null), configured: status(null).configured }); });

router.post('/google/export', async (req, res, next) => {
  const sid = getSessionId(req, res, { create: false });
  if (sid && running.has(sid)) return res.status(409).json({ error: 'An export is already running. Please wait for it to finish.', code: 'EXPORT_IN_PROGRESS' });
  try {
    const authClient = clientFor(sid);                       // 401 / 501 before doing any work
    const set = resultSets.get(String(req.body?.resultSetId || ''));
    const scope = req.body?.scope === 'view' ? 'view' : 'all';
    const params = parseGridParams({ ...req.body, pageSize: 'all' });
    const tables = buildTables(set, store.get(), scope, params);
    const rows = tables.reduce((n, t) => n + t.rows.length, 0);
    if (!rows) return res.status(400).json({ error: 'There are no rows to export for this selection.', code: 'NOTHING_TO_EXPORT' });
    const requested = String(req.body?.title || '').trim().slice(0, 150);
    running.add(sid);
    const result = await exportTables({ authClient, title: requested || `DataPilot – ${String(set.query || 'search results').slice(0, 80)} – ${new Date().toISOString().slice(0, 10)}`, tables });
    res.json({ ...result, expectedRows: rows, verified: result.totalRows === rows });
  } catch (e) {
    if (e.status) { if (e.code === 'GOOGLE_AUTH_REQUIRED') await disconnect(sid).catch(() => {}); return fail(res, e); }
    next(e);
  } finally { if (sid) running.delete(sid); }
});
export default router;
