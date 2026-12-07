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
export function uploadWorkbook(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose an .xlsx, .xls, or .csv file.' });
    const ext = req.file.originalname.toLowerCase().match(/\.[^.]+$/)?.[0];
    if (!allowed.has(ext)) return res.status(415).json({ error: 'Only Excel workbooks and CSV files are supported.' });
    if (ext !== '.csv') {
      const isZip = req.file.buffer[0] === 0x50 && req.file.buffer[1] === 0x4b;
      const isOle = req.file.buffer.subarray(0,8).equals(Buffer.from('D0CF11E0A1B11AE1','hex'));
      if (!isZip && !isOle) return res.status(400).json({ error: 'File contents do not look like an Excel workbook.' });
    }
    const parsed = parseWorkbook(req.file.buffer, req.file.originalname);
    store.replace(parsed);
    res.json(store.status());
  } catch (error) { next(error); }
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
    const parsed = parseWorkbook(buffer, filename);
    store.replace(parsed);
    res.json(store.status());
  } catch (error) { if (error instanceof TypeError || error?.code === 'ERR_INVALID_URL') error.status = 400; next(error); }
}
export { config };
