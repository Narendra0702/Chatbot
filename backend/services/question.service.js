import { normalize } from './excel.service.js';
const ID_HINTS = /(^|\b)(id|uid|number|no\.?|serial|locomotive|engine|code|asset)(\b|$)/i;
const STOP = new Set(['find','show','give','tell','what','where','which','all','about','details','detail','information','info','for','the','is','are','of','a','an','in','on','to','me','please','compare','with','and','or','has','have','current','status','record','records']);
export function extractIdentifier(question, recordsColumns, indexes) {
  const text = String(question).normalize('NFKC');
  for (const column of recordsColumns.filter(c => ID_HINTS.test(c))) {
    const map = indexes.get(column);
    if (!map) continue;
    for (const [value, ids] of map) if (value && value.length >= 2 && text.toLocaleLowerCase().includes(value) && ids.length < 500) return { column, value, indexes: ids };
  }
  return null;
}
export function inferRequestedColumn(question, columns) {
  const q = normalize(question);
  const direct = columns.find(c => q.includes(normalize(c)));
  if (direct) return direct;
  const synonyms = { status: ['status','active','inactive'], location: ['location','located','where','place'], division: ['division'], zone: ['zone','railway'], type: ['type','class','model'], number: ['number','no'], uid: ['uid','unique id'] };
  for (const [hint, aliases] of Object.entries(synonyms)) if (aliases.some(a => q.includes(a))) { const col = columns.find(c => normalize(c).includes(hint)); if (col) return col; }
  return null;
}
export function tokenize(question) { return normalize(question).split(/[^\p{L}\p{N}]+/u).filter(t => t.length > 1 && !STOP.has(t)); }
export function classifyQuestion(question) { const q = normalize(question); return /\b(compare|difference|different)\b/.test(q) ? 'compare' : /\b(all|list|find|search|show)\b/.test(q) ? 'search' : 'record'; }
