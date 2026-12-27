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
  // 12 distinct fault types, 100 total records
  pushN(35, '1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB');
  pushN(25, '1001', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB');
  pushN(15, '1002', 'WAG-9', 'F03', 'Traction motor overheating', 'Chennai Central', 'SR', 'ED');
  pushN(8, '1002', 'WAG-9', 'F04', 'Auxiliary converter trip', 'Chennai Central', 'SR', 'ED');
  pushN(6, '1003', 'WAP-5', 'F05', 'Wheel slip detected', 'Itarsi Jn', 'WCR', 'ET');
  pushN(3, '1003', 'WAP-5', 'F06', 'Low oil pressure', 'Itarsi Jn', 'WCR', 'ET');
  pushN(2, '1001', 'WAP-7', 'F07', 'VCB tripped', 'Kanpur Central', 'NCR', 'GZB');
  pushN(2, '1001', 'WAP-7', 'F08', 'Earth fault', 'Kanpur Central', 'NCR', 'GZB');
  pushN(1, '1001', 'WAP-7', 'F09', 'Compressor failure', 'Kanpur Central', 'NCR', 'GZB');
  pushN(1, '1001', 'WAP-7', 'F10', 'Hot axle box', 'Kanpur Central', 'NCR', 'GZB');
  pushN(1, '1002', 'WAG-9', 'F11', 'Communication failure', 'Chennai Central', 'SR', 'ED');
  pushN(1, '1003', 'WAP-5', 'F12', 'Air leakage', 'Itarsi Jn', 'WCR', 'ET');

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'adv.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('1 & 2: top 10 most common faults and 10 least frequent faults', async () => {
  const env = makeEnv();
  const top10 = await answerQuestion(env.store, 'Which are the top 10 most common faults across all locomotives?', [], env.sets);
  assert.equal(top10.aggregate.mode, 'faults');
  const topPage = pageAggregate(env.sets.getAggregate(top10.aggregate.id), {});
  assert.equal(topPage.rows.length, 10);
  assert.equal(topPage.rows[0].v[0], 'Emergency brake application');
  assert.equal(topPage.rows[0].v[2], 35);

  const least10 = await answerQuestion(env.store, 'Which 10 faults occur least frequently?', [], env.sets);
  assert.equal(least10.aggregate.mode, 'faults');
  const leastPage = pageAggregate(env.sets.getAggregate(least10.aggregate.id), {});
  assert.equal(leastPage.rows.length, 10);
  assert.equal(leastPage.rows[0].v[2], 1);
});

test('3 & 4: percentage of emergency braking faults & highest percentage fault', async () => {
  const env = makeEnv();
  const ebPct = await answerQuestion(env.store, 'What percentage of total faults are emergency braking faults?', [], env.sets);
  assert.match(ebPct.answer, /35% of total faults \(35 of 100/);

  const highest = await answerQuestion(env.store, 'Which fault accounts for the highest percentage of total faults?', [], env.sets);
  assert.equal(highest.aggregate.mode, 'faults');
  assert.match(highest.answer, /Emergency brake application \(35×, 35%\)/);
});

test('5 & 6: faults occurring >5 and <20 times, and faults occurring only once', async () => {
  const env = makeEnv();
  const range = await answerQuestion(env.store, 'Show faults that occurred more than 5 times but less than 20 times.', [], env.sets);
  assert.equal(range.aggregate.mode, 'faults');
  const rangePage = pageAggregate(env.sets.getAggregate(range.aggregate.id), {});
  assert.deepEqual(rangePage.rows.map((r) => [r.v[0], r.v[2]]), [
    ['Traction motor overheating', 15],
    ['Auxiliary converter trip', 8],
    ['Wheel slip detected', 6]
  ]);

  const once = await answerQuestion(env.store, 'Which faults have occurred only once?', [], env.sets);
  assert.equal(once.aggregate.mode, 'faults');
  const oncePage = pageAggregate(env.sets.getAggregate(once.aggregate.id), {});
  assert.equal(oncePage.rows.length, 4);
  assert.ok(oncePage.rows.every((r) => r.v[2] === 1));
});

test('7: how many different types of faults are recorded', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'How many different types of faults are recorded?', [], env.sets);
  assert.match(res.answer, /12 distinct fault types recorded across 100 fault records/);
});

test('8: faults that have never occurred in a particular zone', async () => {
  const env = makeEnv();
  const askZone = await answerQuestion(env.store, 'Which faults have never occurred in a particular zone?', [], env.sets);
  assert.match(askZone.answer, /Which zone do you mean/);

  const neverNcr = await answerQuestion(env.store, 'Which faults have never occurred in NCR?', [], env.sets);
  assert.equal(neverNcr.aggregate.mode, 'faults');
  const page = pageAggregate(env.sets.getAggregate(neverNcr.aggregate.id), {});
  const names = page.rows.map((r) => r.v[0]);
  assert.ok(!names.includes('Emergency brake application'));
  assert.ok(names.includes('Traction motor overheating'));
  assert.ok(names.includes('Wheel slip detected'));
  assert.equal(page.rows.length, 6);
});

test('9: top 5 recurring faults for each locomotive', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show the top 5 recurring faults for each locomotive.', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.equal(page.rows.length, 3); // all 3 locomotives
  const faultsCol = res.aggregate.columns.findIndex((c) => c.label === 'Faults');
  const loco1001Faults = String(page.rows[0].v[faultsCol]).split(', ');
  assert.equal(loco1001Faults.length, 5); // 1001 has 6 distinct faults, capped to top 5
});

test('10: Pareto 80% of all recorded failures', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which faults account for 80% of all recorded failures?', [], env.sets);
  assert.equal(res.aggregate.mode, 'faults');
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // 35 + 25 + 15 + 8 = 83% (4 fault types)
  assert.equal(page.rows.length, 4);
  assert.match(res.answer, /4 fault types account for 83% \(target 80%\)/);
  assert.equal(res.aggregate.columns.at(-1).label, 'Cumulative %');
  assert.equal(page.rows.at(-1).v.at(-1), 83);
});
