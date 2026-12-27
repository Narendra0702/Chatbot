import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets } from '../services/results.service.js';
import { answerQuestion } from '../services/rag.service.js';
import { pageAggregate } from '../services/aggregate.service.js';

const H = ['Date /Time', 'Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];

function makeEnv() {
  const rowsA = [];
  const pushA = (n, dt, loco, cls, code, desc, loc, zone, shed) => {
    for (let i = 0; i < n; i++) rowsA.push([dt, loco, cls, code, desc, loc, zone, shed]);
  };
  // 1001 (WAP-7): 25 faults (outlier vs class mates 1002 & 1003 who have 2 each!) + multiple serious faults + duplicate rows!
  pushA(15, '05/01/2026', '1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB');
  pushA(5, '06/01/2026', '1001', 'WAP-7', 'F03', 'Traction motor overheating', 'Kanpur Central', 'NCR', 'GZB');
  pushA(5, '07/01/2026', '1001', 'WAP-7', 'F08', 'Earth fault in main circuit', 'Kanpur Central', 'NCR', 'GZB');
  // 1002 (WAP-7): 2 faults
  pushA(2, '08/01/2026', '1002', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', '');
  // 1003 (WAP-7): 2 faults
  pushA(2, '09/01/2026', '1003', 'WAP-7', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');
  // 2001 (WAG-9): 4 faults in SR, plus 1 conflicting row in file B with class WAP-5 and shed CNB!
  pushA(4, '10/01/2026', '2001', 'WAG-9', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');

  const rowsB = [
    ['11/01/2026', '2001', 'WAP-5', 'F02', 'Pantograph fault', 'Kanpur Anwarganj', 'NCR', 'CNB'],
    ['12/01/2026', '3001', 'WAG-9', 'F02', 'Pantograph fault', '', 'SR', 'ED']
  ];

  const book = (name, rows) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  };
  const store = createDatasetStore();
  store.add(parseWorkbook(book('fileA.xlsx', rowsA), 'fileA.xlsx'));
  store.add(parseWorkbook(book('fileB.xlsx', rowsB), 'fileB.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('51 & 52: explain why this locomotive has highest fault frequency & most repeated faults', async () => {
  const env = makeEnv();
  const first = await answerQuestion(env.store, 'WAP-7 loco 1001', [], env.sets);
  const why = await answerQuestion(env.store, 'Why does this locomotive have the highest fault frequency?', [], env.sets, { context: first.context });
  assert.equal(why.aggregate.mode, 'single_loco');
  assert.match(why.answer, /1001.*driven primarily by Emergency brake application/i);

  const rep = await answerQuestion(env.store, 'What are the most repeated faults in this locomotive?', [], env.sets, { context: first.context });
  assert.equal(rep.aggregate.mode, 'single_loco');
  assert.match(rep.answer, /Emergency brake application \(15×/);
});

test('53: which locomotives should be investigated first based on fault frequency', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotives should be investigated first based on fault frequency?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(p.rows[0].v[0], '1001');
});

test('54: identify locomotives with unusually high fault counts compared with their class', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Identify locomotives with unusually high fault counts compared with their class.', [], env.sets);
  assert.equal(res.aggregate.mode, 'class_outliers');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows[0].v.slice(0, 3), ['1001', 'WAP-7', 25]);
  assert.ok(p.rows[0].v[4] >= 2);
});

test('55: unusual fault patterns in NCR', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Are there any unusual fault patterns in NCR?', [], env.sets);
  assert.equal(res.aggregate.mode, 'zone_anomalies');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.ok(p.rows.length > 0);
  assert.match(res.answer, /NCR/);
});

test('56: locomotives with multiple types of serious faults', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotives have multiple types of serious faults?', [], env.sets);
  assert.equal(res.aggregate.mode, 'serious_faults');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[2]]), [['1001', 3]]);
});

test('57 & 58: duplicate fault records & conflicting records for the same locomotive', async () => {
  const env = makeEnv();
  const dup = await answerQuestion(env.store, 'Find duplicate fault records in the uploaded files.', [], env.sets);
  assert.equal(dup.aggregate.mode, 'duplicate_records');
  const pDup = pageAggregate(env.sets.getAggregate(dup.aggregate.id), {});
  assert.equal(pDup.rows[0].v[0], '1001');
  assert.equal(pDup.rows[0].v[4], 15);

  const conf = await answerQuestion(env.store, 'Are there conflicting records for the same locomotive?', [], env.sets);
  assert.equal(conf.aggregate.mode, 'conflicting_locos');
  const pConf = pageAggregate(env.sets.getAggregate(conf.aggregate.id), {});
  assert.equal(pConf.rows.length, 1);
  assert.equal(pConf.rows[0].v[0], '2001');
  assert.match(String(pConf.rows[0].v[1]), /Multiple Classes/);
});

test('59 & 60: columns containing missing information & overall summary of all uploaded Excel files', async () => {
  const env = makeEnv();
  const miss = await answerQuestion(env.store, 'Which columns contain missing information?', [], env.sets);
  assert.equal(miss.aggregate.mode, 'missing_columns');
  const pMiss = pageAggregate(env.sets.getAggregate(miss.aggregate.id), {});
  assert.equal(pMiss.rows.length, 2); // Shed in fileA (2), Location in fileB (1)

  const sum = await answerQuestion(env.store, 'Give me an overall summary of all uploaded Excel files.', [], env.sets);
  assert.equal(sum.aggregate.mode, 'overall_summary');
  const pSum = pageAggregate(env.sets.getAggregate(sum.aggregate.id), {});
  assert.equal(pSum.rows.length, 2);
  assert.match(sum.answer, /2 files, 2 worksheets, 35 records/);
});
