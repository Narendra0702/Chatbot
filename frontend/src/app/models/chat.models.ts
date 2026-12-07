export interface DatasetStatus { loaded: boolean; filename?: string; recordCount: number; worksheetCount: number; worksheets: string[]; columns: string[]; }
export interface RecordRow { [key: string]: unknown; _source?: { worksheet: string; row: number }; }
export interface ChatResponse { answer: string; records: RecordRow[]; total: number; intent: string; requestedColumn?: string | null; hasMore?: boolean; }
export interface ChatMessage { role: 'user' | 'assistant'; content: string; records?: RecordRow[]; total?: number; }
