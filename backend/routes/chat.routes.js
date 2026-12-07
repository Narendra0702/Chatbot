import { Router } from 'express';
import { store } from '../controllers/upload.controller.js';
import { answerQuestion } from '../services/rag.service.js';
const router = Router();
router.post('/chat', async (req, res, next) => {
  try {
    const question = String(req.body?.question || '').trim();
    if (!question || question.length > 2000) return res.status(400).json({ error: 'Question must be between 1 and 2000 characters.' });
    res.json(await answerQuestion(store, question, req.body?.history));
  } catch (error) { next(error); }
});
export default router;
