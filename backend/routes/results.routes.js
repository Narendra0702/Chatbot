import { Router } from 'express';
import { store } from '../controllers/upload.controller.js';
import { resultSets } from '../services/resultsets.singleton.js';
import { parseGridParams, queryResultSet } from '../services/results.service.js';
import { buildXlsx, exportFilename } from '../services/export.service.js';
import { pageAggregate } from '../services/aggregate.service.js';
const router = Router();
const wrap = (fn) => (req, res, next) => { try { fn(req, res); } catch (e) { if (e.status) return res.status(e.status).json({ error: e.message, code: e.code }); next(e); } };

router.get('/results/:id', wrap((req, res) => {
  const set = resultSets.get(req.params.id);
  res.set('Cache-Control', 'no-store').json(queryResultSet(set, store.get(), parseGridParams(req.query)));
}));

// Excel export. scope=all -> every matching record on every worksheet; scope=view -> the current worksheet with filters/sort applied.
router.get('/results/:id/export', wrap((req, res) => {
  const set = resultSets.get(req.params.id), dataset = store.get();
  const scope = req.query.scope === 'view' ? 'view' : 'all';
  const { buffer, rows } = buildXlsx(set, dataset, scope, parseGridParams({ ...req.query, pageSize: 'all' }));
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${exportFilename(set, 'xlsx')}"`, 'X-Exported-Rows': String(rows), 'Cache-Control': 'no-store', 'Access-Control-Expose-Headers': 'X-Exported-Rows' });
  res.send(buffer);
}));

// Aggregated tables (fault frequency / faults per locomotive): sorted + paged on the server.
router.get('/aggregates/:id', wrap((req, res) => {
  const set = resultSets.getAggregate(req.params.id);
  const sort = req.query.sort === undefined || req.query.sort === '' ? null : Number(req.query.sort);
  const page = pageAggregate(set, { page: req.query.page, pageSize: req.query.pageSize, sort, dir: String(req.query.dir).toLowerCase() === 'desc' ? 'desc' : 'asc' });
  res.set('Cache-Control', 'no-store').json({ id: set.id, mode: set.mode, title: set.title, subtitle: set.subtitle, groupBy: set.groupBy, totalRecords: set.totalRecords, totalGroups: set.totalGroups, columns: set.columns, loco: set.loco, sort, dir: req.query.dir === 'desc' ? 'desc' : 'asc', ...page });
}));
// Click-through: the raw Excel rows behind one aggregate row, as a normal result set for the grid.
router.post('/aggregates/:id/drill', wrap((req, res) => {
  const set = resultSets.drill(req.params.id, req.body?.row);
  res.json({ resultSetId: set.id, total: set.total, query: set.query, highlightTerms: set.highlightTerms });
}));
export default router;
