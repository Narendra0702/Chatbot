import { classifyQuestion, extractIdentifier, inferRequestedColumn, tokenize } from './question.service.js';
import { filterRecords } from './search.service.js';
import { generateGroundedAnswer } from './llm.service.js';
const NOT_FOUND = 'I could not find this information in the uploaded Excel database.';
export async function answerQuestion(store, question, history = []) {
  const dataset = store.get();
  if (!dataset) return { answer: 'Upload an Excel workbook first.', records: [], total: 0, intent: 'search' };
  const intent = classifyQuestion(question), id = extractIdentifier(question, dataset.columns, new Map(dataset.columns.map(c => [c, store.index(c)])));
  let results;
  if (id) results = id.indexes.map(i => dataset.records[i]);
  else {
    const tokens = tokenize(question);
    const matching = dataset.records.filter(row => tokens.some(t => dataset.columns.some(c => String(row[c] ?? '').toLocaleLowerCase().includes(t))));
    results = matching;
  }
  const column = inferRequestedColumn(question, dataset.columns);
  if (!results.length) return { answer: NOT_FOUND, records: [], total: 0, intent, requestedColumn: column };
  const requested = column && id ? results.map(record => ({ ...record, _requestedValue: record[column] })) : results;
  const excerpt = requested.slice(0, 8);
  let answer = id ? `${results.length === 1 ? 'Found one matching record' : `Found ${results.length} matching records`} for ${id.column} ${String(results[0][id.column])}.` : `Found ${results.length} matching records.`;
  if (column && id && results.length === 1) answer += ` ${column}: ${results[0][column] === '' ? 'This field is blank in the workbook.' : results[0][column]}`;
  const contextualHistory = Array.isArray(history) ? history.slice(-4).map(x => String(x?.content || '').slice(0, 500)).join('\n') : '';
  answer = await generateGroundedAnswer({ question, history: contextualHistory, records: excerpt, fallback: answer });
  return { answer, records: excerpt, total: results.length, intent, requestedColumn: column, hasMore: results.length > excerpt.length };
}
export { NOT_FOUND };
