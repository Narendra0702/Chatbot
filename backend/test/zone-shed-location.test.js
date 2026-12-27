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
  // NCR / GZB / Kanpur Central: 110 faults (2 locos -> avg 55)
  pushN(80, '1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB');
  pushN(30, '1002', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB');
  // NCR / CNB / Kanpur Anwarganj: 10 faults across 4 distinct fault types (widest variety!)
  pushN(4, '1003', 'WAG-9', 'F03', 'Traction motor overheating', 'Kanpur Anwarganj', 'NCR', 'CNB');
  pushN(2, '1003', 'WAG-9', 'F04', 'Auxiliary converter trip', 'Kanpur Anwarganj', 'NCR', 'CNB');
  pushN(2, '1003', 'WAG-9', 'F05', 'Wheel slip detected', 'Kanpur Anwarganj', 'NCR', 'CNB');
  pushN(2, '1003', 'WAG-9', 'F06', 'Low oil pressure', 'Kanpur Anwarganj', 'NCR', 'CNB');
  // SR / ED / Chennai Central: 45 faults across 3 locos (avg 15)
  pushN(20, '2001', 'WAG-9', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED');
  pushN(15, '2002', 'WAP-7', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');
  pushN(10, '2003', 'WAP-5', 'F07', 'Compressor failure', 'Chennai Central', 'SR', 'ED');
  // WCR / ET / Itarsi Jn: 20 faults (1 loco -> avg 20)
  pushN(20, '3001', 'WAG-9', 'F02', 'Pantograph fault', 'Itarsi Jn', 'WCR', 'ET');
  // ER / HWH / Howrah Jn: 5 faults
  pushN(5, '4001', 'WAP-7', 'F01', 'Emergency brake application', 'Howrah Jn', 'ER', 'HWH');
  // CR / AQ / Nagpur Jn: 3 faults
  pushN(3, '5001', 'WAG-9', 'F02', 'Pantograph fault', 'Nagpur Jn', 'CR', 'AQ');

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'zones.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('21 & 22: railway zone with highest faults & compare SR, NCR and WCR', async () => {
  const env = makeEnv();
  const topZone = await answerQuestion(env.store, 'Which railway zone has the highest number of faults?', [], env.sets);
  assert.equal(topZone.aggregate.mode, 'zone');
  const p1 = pageAggregate(env.sets.getAggregate(topZone.aggregate.id), {});
  assert.equal(p1.rows[0].v[0], 'NCR');
  assert.equal(p1.rows[0].v[2], 120);

  const cmp = await answerQuestion(env.store, 'Compare SR, NCR and WCR based on total faults.', [], env.sets);
  assert.equal(cmp.aggregate.mode, 'zone');
  const p2 = pageAggregate(env.sets.getAggregate(cmp.aggregate.id), {});
  assert.deepEqual(p2.rows.map((r) => [r.v[0], r.v[2]]), [
    ['NCR', 120],
    ['SR', 45],
    ['WCR', 20]
  ]);
});

test('23 & 24: shed with max faults & top 5 stations with highest fault records', async () => {
  const env = makeEnv();
  const topShed = await answerQuestion(env.store, 'Which shed has reported the maximum number of faults?', [], env.sets);
  assert.equal(topShed.aggregate.mode, 'shed');
  assert.equal(pageAggregate(env.sets.getAggregate(topShed.aggregate.id), {}).rows[0].v[0], 'GZB');

  const top5Stations = await answerQuestion(env.store, 'Show the top 5 stations with the highest fault records.', [], env.sets);
  assert.equal(top5Stations.aggregate.mode, 'location');
  const stPage = pageAggregate(env.sets.getAggregate(top5Stations.aggregate.id), {});
  assert.equal(stPage.rows.length, 5);
  assert.equal(stPage.rows[0].v[0], 'Kanpur Central');
});

test('25: average number of faults per locomotive in each zone', async () => {
  const env = makeEnv();
  const avg = await answerQuestion(env.store, 'What is the average number of faults per locomotive in each zone?', [], env.sets);
  assert.equal(avg.aggregate.mode, 'zone');
  const p = pageAggregate(env.sets.getAggregate(avg.aggregate.id), {});
  // NCR: 120 / 3 = 40; WCR: 20 / 1 = 20; SR: 45 / 3 = 15
  assert.equal(p.rows[0].v[0], 'NCR');
  assert.equal(p.rows[0].v[4], 40);
  assert.match(avg.answer, /Average faults per locomotive by Zone/);
});

test('26: zone with highest emergency braking incidents', async () => {
  const env = makeEnv();
  const eb = await answerQuestion(env.store, 'Which zone has the highest emergency braking incidents?', [], env.sets);
  assert.equal(eb.aggregate.mode, 'zone');
  const p = pageAggregate(env.sets.getAggregate(eb.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[2]]), [
    ['NCR', 80],
    ['SR', 20],
    ['ER', 5]
  ]);
});

test('27: locomotives that reported faults in Chennai and belong to SR', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show all locomotives that reported faults in Chennai and belong to SR.', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => r.v[0]), ['2001', '2002', '2003']);
});

test('28: sheds with more than 100 fault records', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which sheds have more than 100 fault records?', [], env.sets);
  assert.equal(res.aggregate.mode, 'shed');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(p.rows.map((r) => [r.v[0], r.v[2]]), [['GZB', 110]]);
});

test('29: compare Kanpur Central and Kanpur Anwarganj + widest variety of fault types', async () => {
  const env = makeEnv();
  const cmp = await answerQuestion(env.store, 'Compare Kanpur Central and Kanpur Anwarganj.', [], env.sets);
  assert.equal(cmp.aggregate.mode, 'location');
  const p1 = pageAggregate(env.sets.getAggregate(cmp.aggregate.id), {});
  assert.deepEqual(p1.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Kanpur Central', 110],
    ['Kanpur Anwarganj', 10]
  ]);

  const variety = await answerQuestion(env.store, 'Which location has the widest variety of fault types?', [], env.sets);
  assert.equal(variety.aggregate.mode, 'location');
  const p2 = pageAggregate(env.sets.getAggregate(variety.aggregate.id), {});
  assert.equal(p2.rows[0].v[0], 'Kanpur Anwarganj');
  const distCol = variety.aggregate.columns.findIndex((c) => c.label === 'Distinct Fault Types');
  assert.equal(p2.rows[0].v[distCol], 4);
});
