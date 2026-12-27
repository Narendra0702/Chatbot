import pkg from '@googleapis/sheets';
import { GoogleAuthError } from './oauth.service.js';
const { sheets: sheetsApi } = pkg;

const MAX_CELLS_PER_SPREADSHEET = 10_000_000, MAX_CELL_CHARS = 50_000;
const CHUNK_CELLS = 40_000, CHUNK_CHARS = 1_000_000, MAX_RETRIES = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GoogleExportError extends Error { constructor(message, status = 502, code = 'GOOGLE_EXPORT_FAILED') { super(message); this.status = status; this.code = code; } }

function statusOf(e) { return Number(e?.code) || e?.response?.status || e?.status || 0; }
function translate(e) {
  const status = statusOf(e), reason = e?.response?.data?.error?.errors?.[0]?.reason || e?.response?.data?.error?.status || '', raw = String(e?.response?.data?.error?.message || e?.message || '');
  if (e instanceof GoogleExportError || e instanceof GoogleAuthError) return e;
  if (/invalid_grant|invalid_client|unauthorized_client/i.test(raw) || status === 401) return new GoogleAuthError('Your Google connection expired or was revoked. Please reconnect and try again.', 401, 'GOOGLE_AUTH_REQUIRED');
  if (status === 429 || reason === 'rateLimitExceeded' || reason === 'RESOURCE_EXHAUSTED') return new GoogleExportError('Google Sheets API limit reached. Wait a minute and try the export again.', 429, 'GOOGLE_RATE_LIMIT');
  if (status === 403 && /has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test(raw + reason)) return new GoogleExportError('The Google Sheets API is not enabled for this Google Cloud project. Enable it in the Cloud Console and retry.', 502, 'GOOGLE_API_DISABLED');
  if (status === 403) return new GoogleExportError('Google refused the request (insufficient permission). Disconnect and reconnect your Google account, approving access.', 403, 'GOOGLE_FORBIDDEN');
  if (status === 400) return new GoogleExportError(`Google rejected the export data: ${raw.slice(0, 200)}`, 400, 'GOOGLE_BAD_REQUEST');
  return new GoogleExportError('Google Sheets could not complete the export. Please try again.', 502, 'GOOGLE_EXPORT_FAILED');
}

async function withRetry(fn, sleepFn = sleep) {
  for (let attempt = 0; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      const status = statusOf(e), retriable = status === 429 || status >= 500 || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(e?.code);
      if (!retriable || attempt >= MAX_RETRIES) throw translate(e);
      const retryAfter = Number(e?.response?.headers?.['retry-after']);
      await sleepFn(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(65_000, 2 ** attempt * 1000 + Math.random() * 500));
    }
  }
}

const cellValue = (v, stats) => { const s = v == null ? '' : String(v); if (s.length > MAX_CELL_CHARS) { stats.truncated++; return s.slice(0, MAX_CELL_CHARS - 1) + '…'; } return s; };
const tabName = (name, used) => { const base = String(name).replace(/[[\]*?:/\\]/g, '-').slice(0, 100) || 'Sheet'; let t = base, n = 2; while (used.has(t.toLowerCase())) t = `${base.slice(0, 95)} (${n++})`; used.add(t.toLowerCase()); return t; };
const quote = (title) => `'${title.replace(/'/g, "''")}'`;

export function planChunks(rows, columns) {
  const chunks = []; let current = [], cells = 0, chars = 0;
  for (const row of rows) {
    const rc = row.reduce((n, v) => n + v.length, 0);
    if (current.length && (cells + columns > CHUNK_CELLS || chars + rc > CHUNK_CHARS)) { chunks.push(current); current = []; cells = 0; chars = 0; }
    current.push(row); cells += columns; chars += rc;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Creates a NEW spreadsheet (never touches existing ones) with one tab per table and writes headers + every row.
 * Values are sent RAW so text such as 00123 or =SUM() is stored literally, exactly as in the source workbook.
 */
export async function exportTables({ authClient, title, tables, api, sleepFn }) {
  const sheets = api || sheetsApi({ version: 'v4', auth: authClient });
  const totalCells = tables.reduce((n, t) => n + (t.rows.length + 1) * Math.max(t.headers.length, 1), 0);
  if (totalCells > MAX_CELLS_PER_SPREADSHEET) throw new GoogleExportError(`This export has ${totalCells.toLocaleString()} cells, above Google Sheets' 10,000,000-cell limit. Export fewer worksheets or filter the results first.`, 413, 'GOOGLE_TOO_LARGE');
  const stats = { truncated: 0 }, used = new Set();
  const prepared = tables.map((t) => ({ title: tabName(t.title, used), headers: t.headers.map((h) => cellValue(h, stats)), rows: t.rows.map((r) => r.map((v) => cellValue(v, stats))) }));

  const created = await withRetry(() => sheets.spreadsheets.create({
    requestBody: {
      properties: { title: String(title).slice(0, 200) },
      sheets: prepared.map((t) => ({ properties: { title: t.title, gridProperties: { rowCount: Math.max(t.rows.length + 1, 2), columnCount: Math.max(t.headers.length, 1), frozenRowCount: 1 } } }))
    },
    fields: 'spreadsheetId,spreadsheetUrl,sheets.properties(sheetId,title)'
  }), sleepFn);
  const { spreadsheetId, spreadsheetUrl } = created.data;
  const sheetIds = new Map((created.data.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));

  const result = { spreadsheetId, url: spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`, sheets: [], totalRows: 0, truncatedCells: stats.truncated, warnings: [] };
  try {
    for (const t of prepared) {
      const width = Math.max(t.headers.length, 1);
      let written = 0, next = 1;
      const chunks = [[t.headers], ...planChunks(t.rows, width)];
      for (const chunk of chunks) {
        const res = await withRetry(() => sheets.spreadsheets.values.update({ spreadsheetId, range: `${quote(t.title)}!A${next}`, valueInputOption: 'RAW', requestBody: { majorDimension: 'ROWS', values: chunk } }), sleepFn);
        written += res.data.updatedRows ?? chunk.length; next += chunk.length;
      }
      if (written !== t.rows.length + 1) throw new GoogleExportError(`Google acknowledged ${written} rows for "${t.title}" but ${t.rows.length + 1} were sent. The spreadsheet may be incomplete: ${result.url}`, 502, 'GOOGLE_COUNT_MISMATCH');
      result.sheets.push({ title: t.title, rows: t.rows.length, columns: t.headers.length });
      result.totalRows += t.rows.length;
    }
  } catch (e) { const err = translate(e); err.partialUrl = result.url; throw err; }

  try { // cosmetic only: a failure here must not fail an export whose data is already written
    const requests = [];
    for (const t of prepared) {
      const sheetId = sheetIds.get(t.title); if (sheetId === undefined) continue;
      requests.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.94, blue: 0.99 }, borders: { bottom: { style: 'SOLID' } } } }, fields: 'userEnteredFormat(textFormat,backgroundColor,borders)' } });
      requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: Math.max(t.headers.length, 1) }, properties: { pixelSize: 170 }, fields: 'pixelSize' } });
    }
    if (requests.length) await withRetry(() => sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } }), sleepFn);
  } catch { result.warnings.push('The data was exported, but header formatting could not be applied.'); }
  if (stats.truncated) result.warnings.push(`${stats.truncated} cell(s) exceeded Google's 50,000-character limit and were shortened.`);
  return result;
}
export { translate as translateGoogleError, withRetry };
