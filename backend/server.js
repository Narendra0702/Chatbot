import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import uploadRoutes from './routes/upload.routes.js';
import chatRoutes from './routes/chat.routes.js';
import searchRoutes from './routes/search.routes.js';
import resultsRoutes from './routes/results.routes.js';
import googleRoutes from './routes/google.routes.js';
import { config } from './config/llm.config.js';

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(__dirname, '../frontend/dist/excel-ai-chatbot/browser');

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({
  origin: process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((origin) => origin.trim()).filter(Boolean)
    : isProduction ? false : ['http://localhost:4200']
}));
app.use(express.json({ limit: '128kb' }));
app.get('/api/status', (_req, res) => res.json(globalThis.datasetStore?.status() ?? { loaded: false, recordCount: 0, worksheetCount: 0, worksheets: [], columns: [] }));
app.use('/api', uploadRoutes);
app.use('/api', chatRoutes);
app.use('/api', searchRoutes);
app.use('/api', resultsRoutes);
app.use('/api', googleRoutes);

if (existsSync(frontendDist)) {
  app.use(express.static(frontendDist, { index: 'index.html', maxAge: isProduction ? '1d' : 0 }));
  app.get('*', (_req, res) => res.sendFile(path.join(frontendDist, 'index.html')));
}

app.use((err, _req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `File exceeds the ${Math.round(config.maxUploadBytes / 1024 / 1024)} MiB upload limit.` });
  const status = err.status || 500;
  if (status >= 500) console.error('Request failed:', err.message);
  res.status(status).json({ error: status >= 500 ? 'The request could not be completed.' : err.message });
});

const server = app.listen(config.port, '0.0.0.0', () => console.log(`Excel chatbot listening on port ${config.port}`));
const shutdown = (signal) => {
  console.log(`${signal} received; shutting down gracefully`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
export default app;
