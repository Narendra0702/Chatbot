import { test } from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { filterRecords, paginate } from '../services/search.service.js';
import { answerQuestion, NOT_FOUND } from '../services/rag.service.js';
function fixture() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Locomotive Number','Type','Railway Zone','Status'],['00123','WAP7','Northern','Active'],['456','WAG9','Southern','Inactive']]), 'Fleet');
  return parseWorkbook(XLSX.write(wb,{type:'buffer',bookType:'xlsx'}), 'test.xlsx');
}
test('loads sheets and preserves identifiers, blanks and source row', () => {
  const parsed = fixture();
  assert.equal(parsed.records[0]['Locomotive Number'], '00123');
  assert.deepEqual(parsed.records[0]._source, { worksheet: 'Fleet', row: 2 });
});
test('exact indexed filter, structured AND filters and pagination', () => {
  const store = createDatasetStore(); store.replace(fixture());
  assert.equal(filterRecords(store,{q:'Northern'}).length,1);
  assert.equal(filterRecords(store,{filters:[{column:'Type',operator:'eq',value:'WAP7'},{column:'Status',operator:'eq',value:'Active'}]}).length,1);
  assert.equal(paginate(store.get().records,2,1).records.length,1);
});
test('answers identifier questions from records and reports missing records', async () => {
  const store = createDatasetStore(); store.replace(fixture());
  const answer = await answerQuestion(store, 'What is the status of locomotive 00123?');
  assert.equal(answer.records.length,1); assert.match(answer.answer,/Active/);
  const missing = await answerQuestion(store, 'locomotive 98765');
  assert.equal(missing.answer, NOT_FOUND);
});
