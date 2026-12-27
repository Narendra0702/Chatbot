import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets } from '../services/results.service.js';
import { answerQuestion } from '../services/rag.service.js';
import { pageAggregate } from '../services/aggregate.service.js';

const H = ['Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];

function makeEnv() {
  const rows = [];
  const pushN = (n, loco, cls, code, desc, loc, zone, shed) => {
    for (let i = 0; i < n; i++) rows.push([loco, cls, code, desc, loc, zone, shed]);
  };
  // 12345 (WAP-7): 25 faults total (22 EB, 2 Panto, 1 TM) -> 3 distinct types
  pushN(22, '12345', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB');
  pushN(2, '12345', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB');
  pushN(1, '12345', 'WAP-7', 'F03', 'Traction motor overheating', 'Kanpur Central', 'NCR', 'GZB');
  // 12346 (WAP-7): 10 faults total (5 EB, 5 Panto) -> 2 distinct types
  pushN(5, '12346', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB');
  pushN(5, '12346', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB');
  // 22222 (WAG-9): 10 faults total (5 EB, 5 Panto) -> identical pattern to 12346!
  pushN(5, '22222', 'WAG-9', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED');
  pushN(5, '22222', 'WAG-9', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');
  // 33333 (WAG-9): 6 faults across 4 distinct types (highest distinct count)
  pushN(2, '33333', 'WAG-9', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED');
  pushN(2, '33333', 'WAG-9', 'F04', 'Auxiliary converter trip', 'Chennai Central', 'SR', 'ED');
  pushN(1, '33333', 'WAG-9', 'F05', 'Wheel slip detected', 'Chennai Central', 'SR', 'ED');
  pushN(1, '33333', 'WAG-9', 'F06', 'Low oil pressure', 'Chennai Central', 'SR', 'ED');
  // 44444 (WAP-5): 22 faults (unique fault only on 44444)
  pushN(22, '44444', 'WAP-5', 'F07', 'Compressor failure', 'Itarsi Jn', 'WCR', 'ET');

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'compare.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('11, 12, 13: compare two locos, which has more, and difference in fault counts', async () => {
  const env = makeEnv();
  const cmp = await answerQuestion(env.store, 'Compare locomotive 12345 and 12346 based on total faults.', [], env.sets);
  assert.equal(cmp.aggregate.mode, 'fleet');
  assert.match(cmp.answer, /12345.*has more faults than.*12346.*25 vs 10.*difference: 15/i);

  const whichMore = await answerQuestion(env.store, 'Which locomotive has more faults, 12345 or 12346?', [], env.sets);
  assert.equal(whichMore.aggregate.mode, 'fleet');
  assert.match(whichMore.answer, /12345.*25 vs 10/);

  const askTwo = await answerQuestion(env.store, 'Show the difference in fault counts between two locomotives.', [], env.sets);
  assert.match(askTwo.answer, /Which two locomotives/);

  const diffTwo = await answerQuestion(env.store, 'Show the difference in fault counts between locomotive 12345 and 12346.', [], env.sets);
  assert.match(diffTwo.answer, /difference: 15/);
});

test('14: highest number of emergency braking incidents', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotive has the highest number of emergency braking incidents?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(page.rows[0].v[0], '12345');
  assert.equal(page.rows[0].v[2], 22);
});

test('15 & 16: compare WAP-7 and WAG-9 classes & highest fault frequency class', async () => {
  const env = makeEnv();
  const cmp = await answerQuestion(env.store, 'Compare WAP-7 and WAG-9 locomotives based on fault frequency.', [], env.sets);
  assert.equal(cmp.aggregate.mode, 'classes');
  const cmpPage = pageAggregate(env.sets.getAggregate(cmp.aggregate.id), {});
  assert.deepEqual(cmpPage.rows.map((r) => [r.v[0], r.v[2]]), [
    ['WAP-7', 35],
    ['WAG-9', 16]
  ]);
  assert.match(cmp.answer, /WAP-7 has the highest fault frequency.*35 faults.*difference between top two: 19/i);

  const highest = await answerQuestion(env.store, 'Which locomotive class has the highest fault frequency?', [], env.sets);
  assert.equal(highest.aggregate.mode, 'classes');
  const hPage = pageAggregate(env.sets.getAggregate(highest.aggregate.id), {});
  assert.equal(hPage.rows[0].v[0], 'WAP-7');
  assert.equal(hPage.rows.length, 3);
});

test('17: locomotives with more than 20 faults belonging to WAP-7 class', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotives have more than 20 faults and belong to WAP-7 class?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(page.rows.map((r) => [r.v[0], r.v[1], r.v[2]]), [['12345', 'WAP-7', 25]]);
});

test('18: find locomotives that have experienced the same fault', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Find locomotives that have experienced the same fault.', [], env.sets);
  assert.equal(res.aggregate.mode, 'shared_faults');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // Emergency brake application (4 locos) and Pantograph fault (3 locos)
  assert.equal(page.rows.length, 2);
  assert.equal(page.rows[0].v[0], 'Emergency brake application');
  assert.equal(page.rows[0].v[2], 4);
});

test('19: locomotives with maximum number of different fault types', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotives have the maximum number of different fault types?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(page.rows[0].v[0], '33333'); // 4 distinct types (more than 12345's 3)
  const distCol = res.aggregate.columns.findIndex((c) => c.label === 'Distinct Fault Types');
  assert.equal(page.rows[0].v[distCol], 4);
});

test('20: find locomotives with identical fault patterns', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Find locomotives with identical fault patterns.', [], env.sets);
  assert.equal(res.aggregate.mode, 'patterns');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].v[1], 2);
  assert.match(String(page.rows[0].v[2]), /12346 \(WAP-7\)/);
  assert.match(String(page.rows[0].v[2]), /22222 \(WAG-9\)/);
});
