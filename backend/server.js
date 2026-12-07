import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import uploadRoutes from './routes/upload.routes.js';
import chatRoutes from './routes/chat.routes.js';
import searchRoutes from './routes/search.routes.js';
import { config } from './config/llm.config.js';

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : ['http://localhost:4200'] }));
app.use(express.json({ limit: '128kb' }));
app.get('/api/status', (_req, res) => res.json(globalThis.datasetStore?.status() ?? { loaded: false, recordCount: 0, worksheetCount: 0, worksheets: [], columns: [] }));
app.use('/api', uploadRoutes);
app.use('/api', chatRoutes);
app.use('/api', searchRoutes);
app.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File exceeds the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MiB upload limit.` });
  const status = err.status || 500;
  if (status >= 500) console.error('Request failed:', err.message);
  res.status(status).json({ error: status >= 500 ? 'The request could not be completed.' : err.message });
});
app.listen(config.port, () => console.log(`Excel chatbot API listening on http://localhost:${config.port}`));
export default app;
