import dotenv from 'dotenv';
dotenv.config();
const number = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
export const config = {
  port: number(process.env.PORT, 3000),
  maxUploadBytes: number(process.env.MAX_UPLOAD_MB, 25) * 1024 * 1024,
  llmTimeoutMs: number(process.env.LLM_TIMEOUT_MS, 12000),
  llmProvider: (process.env.LLM_PROVIDER || 'none').toLowerCase(),
  fallbackProvider: (process.env.LLM_FALLBACK_PROVIDER || 'none').toLowerCase(),
  geminiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  groqKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'
};
