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
  const rows = [
    // January 2026 (3 faults: NCR=2, SR=1)
    ['05/01/2026 10:00:00', '1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
    ['08/01/2026 10:00:00', '1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'], // +3 days -> within 7 days!
    ['15/01/2026 12:00:00', '2001', 'WAG-9', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED'],
    // February 2026 (5 faults: NCR=3 (increased!), SR=1, WCR=1)
    ['01/02/2026 08:00:00', '1001', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'],
    ['02/02/2026 09:00:00', '1001', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'], // consecutive days!
    ['10/02/2026 14:00:00', '1002', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
    ['12/02/2026 16:00:00', '2001', 'WAG-9', 'F03', 'Traction motor overheating', 'Chennai Central', 'SR', 'ED'],
    ['20/02/2026 18:00:00', '3001', 'WAP-5', 'F01', 'Emergency brake application', 'Itarsi Jn', 'WCR', 'ET'],
    // March 2026 (2 faults: SR=2 (increased vs Feb!), NCR=0)
    ['05/03/2026 10:00:00', '2001', 'WAG-9', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED'],
    ['10/03/2026 10:00:00', '2002', 'WAG-9', 'F04', 'Auxiliary converter trip', 'Chennai Central', 'SR', 'ED']
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'dates.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('31, 32, 33: monthly counts, highest month, and compare January and February', async () => {
  const env = makeEnv();
  const monthly = await answerQuestion(env.store, 'How many faults were reported each month?', [], env.sets);
  assert.equal(monthly.aggregate.mode, 'monthly');
  const p1 = pageAggregate(env.sets.getAggregate(monthly.aggregate.id), {});
  assert.deepEqual(p1.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Jan 2026', 3],
    ['Feb 2026', 5],
    ['Mar 2026', 2]
  ]);

  const highest = await answerQuestion(env.store, 'Which month had the highest number of faults?', [], env.sets);
  assert.equal(highest.aggregate.mode, 'monthly');
  assert.match(highest.answer, /Feb 2026 had the highest number of faults with 5 faults/);

  const cmp = await answerQuestion(env.store, 'Compare faults reported in January and February.', [], env.sets);
  assert.equal(cmp.aggregate.mode, 'monthly');
  const p2 = pageAggregate(env.sets.getAggregate(cmp.aggregate.id), {});
  assert.deepEqual(p2.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Jan 2026', 3],
    ['Feb 2026', 5]
  ]);
  assert.match(cmp.answer, /difference: 2 faults/);
});

test('34: faults reported during the last 30 days', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show faults reported during the last 30 days.', [], env.sets);
  // max date is 10/03/2026; last 30 days = 09/02/2026 .. 10/03/2026 -> 5 rows (10/02, 12/02, 20/02, 05/03, 10/03)
  assert.equal(res.total, 5);
  assert.ok(res.resultSetId);
});

test('35: locomotives reporting repeated faults within 7 days', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locomotives reported repeated faults within 7 days?', [], env.sets);
  assert.equal(res.aggregate.mode, 'repeated_window');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(p.rows.length, 2); // 1001 EB (gap 3d) and 1001 Pantograph (gap 1d)
  assert.ok(p.rows.every((r) => r.v[0] === '1001'));
});

test('36: monthly trend of emergency braking incidents', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show the monthly trend of emergency braking incidents.', [], env.sets);
  assert.equal(res.aggregate.mode, 'monthly');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Jan 2026', 2],
    ['Feb 2026', 2],
    ['Mar 2026', 1]
  ]);
});

test('37: zone with increase in faults compared with previous month', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which zone experienced an increase in faults compared with the previous month?', [], env.sets);
  assert.equal(res.aggregate.mode, 'zone_mom');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // Feb -> Mar: SR went 1 -> 2 (+1)
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[1], r.v[2], r.v[3]]), [['SR', 1, 2, 1]]);
});

test('38: locomotives with recurring faults on consecutive days', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Find locomotives with recurring faults on consecutive days.', [], env.sets);
  assert.equal(res.aggregate.mode, 'consecutive_days');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0].v[0], '1001');
  assert.equal(p.rows[0].v[2], 'Pantograph fault');
});

test('39: average time between two faults for a locomotive', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'What is the average time between two faults for a locomotive?', [], env.sets);
  assert.equal(res.aggregate.mode, 'mtbf');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(p.rows.length, 2); // 1001 (4 faults) and 2001 (3 faults)

  const single = await answerQuestion(env.store, 'What is the average time between two faults for locomotive 1001?', [], env.sets);
  assert.equal(single.aggregate.mode, 'mtbf');
  assert.match(single.answer, /Loco 1001 has an average time between faults/);
});

test('40: fault frequency before and after a particular date', async () => {
  const env = makeEnv();
  const askDate = await answerQuestion(env.store, 'Show the fault frequency before and after a particular date.', [], env.sets);
  assert.match(askDate.answer, /Which date do you mean/);

  const res = await answerQuestion(env.store, 'Show the fault frequency before and after 2026-02-01.', [], env.sets);
  assert.equal(res.aggregate.mode, 'before_after');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Before 2026-02-01', 3],
    ['On / After 2026-02-01', 7]
  ]);
});
