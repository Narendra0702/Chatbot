import { Router } from 'express';
import { store } from '../controllers/upload.controller.js';
import { answerQuestion } from '../services/rag.service.js';
import { resultSets } from '../services/resultsets.singleton.js';
const router = Router();
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 5000) : undefined);
/** scope: { fileIds?: string[], sheetKeys?: string[] }  (omit = all files). context: { loco?: { value, class } } from the previous answer. */
function cleanScope(s) { if (!s || typeof s !== 'object') return null; const out = { fileIds: strings(s.fileIds), sheetKeys: strings(s.sheetKeys) }; return out.fileIds || out.sheetKeys ? out : null; }
function cleanContext(c) { const v = c?.loco?.value; return typeof v === 'string' && v && v.length < 100 ? { loco: { value: v, class: typeof c.loco.class === 'string' ? c.loco.class.slice(0, 50) : '', label: typeof c.loco.label === 'string' ? c.loco.label.slice(0, 100) : '' } } : null; }
router.post('/chat', async (req, res, next) => {
  try {
    const question = String(req.body?.question || '').trim();
    if (!question || question.length > 2000) return res.status(400).json({ error: 'Question must be between 1 and 2000 characters.' });
    res.json(await answerQuestion(store, question, req.body?.history, resultSets, { scope: cleanScope(req.body?.scope), context: cleanContext(req.body?.context) }));
  } catch (error) { next(error); }
});
export default router;
