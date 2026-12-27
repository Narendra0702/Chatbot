import multer from 'multer';
import { Router } from 'express';
import { config } from '../config/llm.config.js';
import { uploadWorkbooks, uploadLink, removeFile, store } from '../controllers/upload.controller.js';
const router = Router();
// No file-count limit: any number of workbooks per request (the browser sends them one at a time); each file is capped by size.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes } });
router.post('/upload', upload.fields([{ name: 'files' }, { name: 'file' }]), uploadWorkbooks);
router.post('/upload-link', uploadLink);
router.delete('/files/:id', removeFile);
router.delete('/dataset', (_req, res) => { store.clear(); res.json(store.status()); });
export default router;
