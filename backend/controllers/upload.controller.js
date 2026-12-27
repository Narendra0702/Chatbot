import crypto from 'node:crypto';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { config } from '../config/llm.config.js';
export const store = globalThis.datasetStore || createDatasetStore();
globalThis.datasetStore = store;
const allowed = new Set(['.xlsx','.xls','.csv']);
function spreadsheetUrl(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS links are supported.');
  if (url.hostname === 'docs.google.com' && url.pathname.includes('/spreadsheets/d/')) {
    const match = url.pathname.match(/\/spreadsheets\/d\/([^/]+)/);
    if (!match) throw new Error('Could not read this Google Sheets link.');
    const gid = url.searchParams.get('gid');
    url.pathname = `/spreadsheets/d/${match[1]}/export`;
    url.search = `?format=xlsx${gid ? `&gid=${encodeURIComponent(gid)}` : ''}`;
  }
  return url;
}
/** Validate, de-duplicate and index one file. Never throws: returns { added } | { skipped } | { failed }. */
function ingest(buffer, name) {
  const ext = String(name).toLowerCase().match(/\.[^.]+$/)?.[0];
  if (!allowed.has(ext)) return { failed: { name, status: 415, error: 'Only Excel workbooks and CSV files are supported.' } };
  if (!buffer?.length) return { failed: { name, status: 400, error: 'The file is empty.' } };
  if (ext !== '.csv') {
    const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
    const isOle = buffer.subarray(0, 8).equals(Buffer.from('D0CF11E0A1B11AE1', 'hex'));
    if (!isZip && !isOle) return { failed: { name, status: 400, error: 'File contents do not look like an Excel workbook.' } };
  }
  const hash = crypto.createHash('sha1').update(buffer).digest('hex');
  const same = store.hasHash(hash);
  if (same) return { skipped: { name, reason: `Identical to "${same.name}", which is already loaded.` } };
  try { return { added: store.add(parseWorkbook(buffer, name), { hash, size: buffer.length }) }; }
  catch (e) { return { failed: { name, status: e.status || 400, error: e.message || 'This file could not be read.' } }; }
}
function respond(res, results) {
  const added = results.filter((r) => r.added).map((r) => r.added), skipped = results.filter((r) => r.skipped).map((r) => r.skipped), failed = results.filter((r) => r.failed).map((r) => r.failed);
  const body = { ...store.status(), added, skipped, failed };
  if (!added.length && !skipped.length) return res.status(failed[0]?.status || 400).json({ ...body, error: failed.length === 1 ? failed[0].error : `None of the ${failed.length} files could be loaded. ${failed[0]?.error || ''}`.trim() });
  res.json(body);
}
/** Accepts one or many files (field "files", or legacy "file"); APPENDS them to the loaded data. */
export function uploadWorkbooks(req, res, next) {
  try {
    const list = [...(req.files?.files || []), ...(req.files?.file || [])];
    if (!list.length) return res.status(400).json({ error: 'Choose one or more .xlsx, .xls, or .csv files.' });
    respond(res, list.map((f) => ingest(f.buffer, f.originalname)));
  } catch (error) { next(error); }
}
export const uploadWorkbook = uploadWorkbooks;
export function removeFile(req, res) {
  if (!store.remove(String(req.params.id))) return res.status(404).json({ error: 'That file is no longer loaded.' });
  res.json(store.status());
}
export async function uploadLink(req, res, next) {
  try {
    if (!req.body?.url) return res.status(400).json({ error: 'Paste a spreadsheet or CSV link.' });
    const source = spreadsheetUrl(req.body.url);
    const response = await fetch(source, { redirect: 'follow' });
    if (!response.ok) return res.status(400).json({ error: `Could not download that link (HTTP ${response.status}).` });
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) return res.status(400).json({ error: 'The linked file is empty.' });
    if (buffer.length > config.maxUploadBytes) return res.status(413).json({ error: `Linked file exceeds the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MiB limit.` });
    const pathname = source.pathname.toLowerCase();
    const filename = pathname.endsWith('.csv') ? 'Linked sheet.csv' : 'Linked workbook.xlsx';
    respond(res, [ingest(buffer, filename)]);
  } catch (error) { if (error instanceof TypeError || error?.code === 'ERR_INVALID_URL') error.status = 400; next(error); }
}
export { config };
