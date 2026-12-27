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
  // 1001 (WAP-7): 25 faults in Chennai Central (SR), NO emergency braking, 4 distinct types, >10 faults & <3 EB (0 EB)
  pushN(15, '1001', 'WAP-7', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');
  pushN(5, '1001', 'WAP-7', 'F08', 'Earth fault', 'Chennai Central', 'SR', 'ED');
  pushN(3, '1001', 'WAP-7', 'F03', 'Traction motor overheating', 'Chennai Central', 'SR', 'ED');
  pushN(2, '1001', 'WAP-7', 'F04', 'Auxiliary converter trip', 'Chennai Central', 'SR', 'ED');
  // 1001 also has 30 faults in Kanpur Central (NCR) -> >50 total faults (55), multi-zone (SR+NCR), same Pantograph fault at multiple locations!
  pushN(30, '1001', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB');

  // 1002 (WAP-7): 22 faults in Chennai Central (SR) with 7 EB -> >20 faults in Chennai, >5 EB in SR
  pushN(7, '1002', 'WAP-7', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED');
  pushN(15, '1002', 'WAP-7', 'F02', 'Pantograph fault', 'Chennai Central', 'SR', 'ED');

  // 2001 (WAG-9): 55 faults in CR (sorted by zone: CR before NCR before SR) with 1 EB -> >10 faults & <3 EB (1 EB), >50 total faults
  pushN(1, '2001', 'WAG-9', 'F01', 'Emergency brake application', 'Nagpur Jn', 'CR', 'AQ');
  pushN(54, '2001', 'WAG-9', 'F08', 'Earth fault', 'Nagpur Jn', 'CR', 'AQ');

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'combo.xlsx'));
  const sets = createResultSets(store);
  return { store, sets };
}

test('41 & 42: WAP-7 with >20 faults in Chennai & >5 EB in SR', async () => {
  const env = makeEnv();
  const q41 = await answerQuestion(env.store, 'Find WAP-7 locomotives with more than 20 faults in Chennai.', [], env.sets);
  assert.equal(q41.aggregate.mode, 'fleet');
  const p41 = pageAggregate(env.sets.getAggregate(q41.aggregate.id), {});
  assert.deepEqual(p41.rows.map((r) => r.v[0]), ['1001', '1002']);

  const q42 = await answerQuestion(env.store, 'Show locomotives with emergency braking more than 5 times in SR.', [], env.sets);
  assert.equal(q42.aggregate.mode, 'fleet');
  const p42 = pageAggregate(env.sets.getAggregate(q42.aggregate.id), {});
  assert.deepEqual(p42.rows.map((r) => [r.v[0], r.v[2]]), [['1002', 7]]);
});

test('43: locomotives with more than 3 different fault types', async () => {
  const env = makeEnv();
  const q43 = await answerQuestion(env.store, 'Find locomotives with more than 3 different fault types.', [], env.sets);
  assert.equal(q43.aggregate.mode, 'fleet');
  const p43 = pageAggregate(env.sets.getAggregate(q43.aggregate.id), {});
  assert.deepEqual(p43.rows.map((r) => r.v[0]), ['1001']);
});

test('44 & 45: locomotives with BOTH vs EITHER pantograph and/or earth faults', async () => {
  const env = makeEnv();
  const both = await answerQuestion(env.store, 'Show all locomotives that have both pantograph and earth faults.', [], env.sets);
  assert.equal(both.aggregate.mode, 'fleet');
  const pBoth = pageAggregate(env.sets.getAggregate(both.aggregate.id), {});
  assert.deepEqual(pBoth.rows.map((r) => r.v[0]), ['1001']);

  const either = await answerQuestion(env.store, 'Find locomotives having either pantograph or earth faults.', [], env.sets);
  assert.equal(either.aggregate.mode, 'fleet');
  const pEither = pageAggregate(env.sets.getAggregate(either.aggregate.id), {});
  assert.equal(pEither.rows.length, 3); // 1001, 1002, 2001
});

test('46 & 47: WAP-7 with no EB incidents & >10 faults with <3 EB incidents', async () => {
  const env = makeEnv();
  const noEb = await answerQuestion(env.store, 'Which WAP-7 locomotives have no emergency braking incidents?', [], env.sets);
  assert.equal(noEb.aggregate.mode, 'fleet');
  const pNoEb = pageAggregate(env.sets.getAggregate(noEb.aggregate.id), {});
  assert.deepEqual(pNoEb.rows.map((r) => r.v[0]), ['1001']);

  const compound = await answerQuestion(env.store, 'Find locomotives with more than 10 faults but fewer than 3 emergency braking incidents.', [], env.sets);
  assert.equal(compound.aggregate.mode, 'fleet');
  const pCmp = pageAggregate(env.sets.getAggregate(compound.aggregate.id), {});
  assert.deepEqual(pCmp.rows.map((r) => r.v[0]).sort(), ['1001', '2001']);
});

test('48 & 49: faults in >1 railway zone & same fault at multiple locations', async () => {
  const env = makeEnv();
  const mz = await answerQuestion(env.store, 'Show locomotives with faults in more than one railway zone.', [], env.sets);
  assert.equal(mz.aggregate.mode, 'multi_zone_locos');
  const pMz = pageAggregate(env.sets.getAggregate(mz.aggregate.id), {});
  assert.deepEqual(pMz.rows.map((r) => [r.v[0], r.v[2]]), [['1001', 2]]);

  const ml = await answerQuestion(env.store, 'Find locomotives with the same fault occurring at multiple locations.', [], env.sets);
  assert.equal(ml.aggregate.mode, 'multi_loc_fault');
  const pMl = pageAggregate(env.sets.getAggregate(ml.aggregate.id), {});
  assert.deepEqual(pMl.rows.map((r) => [r.v[0], r.v[2], r.v[3]]), [['1001', 'Pantograph fault', 2]]);
});

test('50: locomotives with more than 50 total faults, sorted by zone', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show locomotives with more than 50 total faults, sorted by zone.', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // 2001 (CR) comes before 1001 (NCR) alphabetically by zone
  assert.deepEqual(p.rows.map((r) => r.v[0]), ['2001', '1001']);
});
