import { Router } from 'express';
import { store } from '../controllers/upload.controller.js';
import { filterRecords, paginate, resolveColumn } from '../services/search.service.js';
const router = Router();
router.get('/search', (req, res) => {
  if (!store.get()) return res.status(409).json({ error: 'Upload a workbook before searching.' });
  let filters = [];
  try { if (req.query.filters) filters = JSON.parse(req.query.filters); } catch { return res.status(400).json({ error: 'filters must be valid JSON.' }); }
  if (!Array.isArray(filters) || filters.length > 20) return res.status(400).json({ error: 'Provide up to 20 filters.' });
  const results = filterRecords(store, { q: String(req.query.q || '').slice(0,500), filters });
  res.json(paginate(results, req.query.page, req.query.pageSize));
});
router.get('/records/:id', (req, res) => {
  const dataset = store.get();
  if (!dataset) return res.status(409).json({ error: 'Upload a workbook before searching.' });
  const id = decodeURIComponent(req.params.id).normalize('NFKC').trim().toLowerCase();
  const candidates = [];
  for (const column of dataset.columns) {
    if (/\b(id|uid|number|no|serial|locomotive|engine|code|asset)\b/i.test(column)) {
      const indexes = store.index(column)?.get(id) || [];
      for (const index of indexes) candidates.push(dataset.records[index]);
    }
  }
  const unique = [...new Set(candidates)];
  if (!unique.length) return res.status(404).json({ error: 'I could not find this information in the uploaded Excel database.' });
  res.json({ records: unique, total: unique.length });
});
router.post('/compare', (req, res) => {
  const dataset = store.get();
  if (!dataset) return res.status(409).json({ error: 'Upload a workbook before searching.' });
  const find = value => {
    const key = String(value ?? '').trim().toLowerCase();
    for (const col of dataset.columns.filter(c => /\b(id|uid|number|no|serial|locomotive|engine|code|asset)\b/i.test(c))) {
      const i = store.index(col)?.get(key)?.[0];
      if (i !== undefined) return dataset.records[i];
    }
    return null;
  };
  const first = find(req.body?.firstId), second = find(req.body?.secondId);
  if (!first || !second) return res.status(404).json({ error: 'One or both identifiers were not found in the uploaded Excel database.' });
  const differences = dataset.columns.filter(column => String(first[column] ?? '') !== String(second[column] ?? '')).map(column => ({ column, first: first[column], second: second[column] }));
  res.json({ first, second, differences });
});
export default router;
