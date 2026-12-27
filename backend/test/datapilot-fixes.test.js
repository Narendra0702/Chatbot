import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets, queryResultSet, parseGridParams } from '../services/results.service.js';
import { answerQuestion } from '../services/rag.service.js';
import { pageAggregate } from '../services/aggregate.service.js';
import { filterRecords } from '../services/search.service.js';

const H = ['Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];
const ROWS = [
  ['12345', 'WAP-7', 'F101', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F102', 'Emergency braking - penalty', 'Kanpur Central', 'NCR', 'GZB'],
  ['12345', 'WAP-7', 'F202', 'Pantograph fault', 'Chennai Express', 'SR', 'ED'],
  ['12345', 'WAP-7', 'F303', 'Traction motor overheating', 'Kanpur Central', 'NCR', 'GZB'],
  ['5432', 'WAG-9', 'F101', 'Emergency brake application', 'Kanpur Central', 'NCR', 'CNB'],
  ['5432', 'WAG-9', 'F102', 'Emergency braking', 'Chennai Express', 'SR', 'ED'],
  ['5432', 'WAG-9', 'F202', 'Pantograph not raising', 'KANPUR ANWRGANJ', 'NCR', 'CNB'],
  ['7777', 'WAP-5', 'F101', 'Emergency brake application', 'Chennai Central', 'SR', 'ED'],
  ['7777', 'WAP-5', 'F303', 'Traction motor 2 overheat', 'KANPUR ANWRGANJ', 'NCR', 'CNB'],
  ['8888', 'WAG-12', 'F404', 'Auxiliary converter trip', 'Chennai Express', 'SR', 'ED']
];

function makeEnv() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...ROWS]), 'Faults');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const store = createDatasetStore();
  store.add(parseWorkbook(buf, 'faults.xlsx'));
  const sets = createResultSets(store);
  return { store, sets, ds: () => store.get() };
}

test('strict exact-phrase location matching: "Kanpur Central" never matches KANPUR ANWRGANJ or Chennai Central', async () => {
  const env = makeEnv();
  const expected = ROWS.filter((r) => r[4] === 'Kanpur Central').length;

  for (const q of ['Kanpur Central', '"Kanpur Central"']) {
    const res = await answerQuestion(env.store, q, [], env.sets);
    assert.equal(res.total, expected);
    const grid = queryResultSet(env.sets.get(res.resultSetId), env.ds(), parseGridParams({ pageSize: 'all' }));
    assert.ok(grid.rows.every((r) => r.v[4] === 'Kanpur Central'));
  }

  const direct = filterRecords(env.store, { q: '"Kanpur Central"' });
  assert.equal(direct.length, expected);
  assert.ok(direct.every((r) => r['Location'] === 'Kanpur Central'));
});

test('location-specific faults search: "fault for location chennai express" returns all faults and loco details', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'fault for location chennai express', [], env.sets);
  const expected = ROWS.filter((r) => r[4] === 'Chennai Express');
  assert.equal(res.total, expected.length);
  assert.match(res.answer, /12345 \(WAP-7\)/);
  assert.match(res.answer, /5432 \(WAG-9\)/);
  assert.match(res.answer, /8888 \(WAG-12\)/);
  const grid = queryResultSet(env.sets.get(res.resultSetId), env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.equal(grid.rows.length, expected.length);
  assert.ok(grid.rows.every((r) => r.v[4] === 'Chennai Express'));
});

test('total faults per loco formats each loco with total count and full fault name list + drill-down', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show total faults per loco', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  assert.match(res.answer, /Loco 12345 \(WAP-7\): total faults 4 — /);
  assert.match(res.answer, /Loco 5432 \(WAG-9\): total faults 3 — /);
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  const faultsCol = res.aggregate.columns.findIndex((c) => c.label === 'Faults');
  assert.ok(faultsCol >= 0);
  assert.match(String(page.rows[0].v[faultsCol]), /Pantograph fault/);
  assert.match(String(page.rows[0].v[faultsCol]), /Traction motor overheating/);
  const drill = env.sets.drill(res.aggregate.id, page.rows[0].rid);
  const raw = queryResultSet(drill, env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.equal(raw.filteredTotal, 4);
});

test('loco-wise emergency braking counts and single-loco emergency braking query', async () => {
  const env = makeEnv();
  const fleetRes = await answerQuestion(env.store, 'locomotives who face emergency braking issue', [], env.sets);
  assert.equal(fleetRes.aggregate.mode, 'fleet');
  assert.equal(fleetRes.total, 5);
  const fleetPage = pageAggregate(env.sets.getAggregate(fleetRes.aggregate.id), {});
  assert.equal(fleetPage.rows.length, 3); // 12345 (2), 5432 (2), 7777 (1)
  const totalCol = fleetRes.aggregate.columns.findIndex((c) => c.label === 'Total Faults');
  assert.equal(fleetPage.rows[0].v[totalCol], 2);

  const singleRes = await answerQuestion(env.store, 'loco 5432 emergency braking', [], env.sets);
  assert.equal(singleRes.aggregate.mode, 'single_loco');
  assert.equal(singleRes.total, 2);
  assert.match(singleRes.answer, /5432.*faced emergency braking 2 times/i);
  const singlePage = pageAggregate(env.sets.getAggregate(singleRes.aggregate.id), {});
  const drill = env.sets.drill(singleRes.aggregate.id, singlePage.rows[0].rid);
  const raw = queryResultSet(drill, env.ds(), parseGridParams({ pageSize: 'all' }));
  assert.ok(raw.rows.every((r) => r.v[0] === '5432'));

  const zeroRes = await answerQuestion(env.store, 'loco 8888 emergency braking', [], env.sets);
  assert.equal(zeroRes.total, 0);
  assert.match(zeroRes.answer, /8888 faced emergency braking 0 times/);
});

test('most faults query recognition & sorted table with class next to loco no.', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show me the locomotive that has most no. of faults', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const labels = res.aggregate.columns.map((c) => c.label);
  assert.deepEqual(labels.slice(0, 3), ['Loco No.', 'Loco Class', 'Total Faults']);
  const page = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  assert.deepEqual(page.rows.map((r) => [r.v[0], r.v[1], r.v[2]]), [
    ['12345', 'WAP-7', 4],
    ['5432', 'WAG-9', 3],
    ['7777', 'WAP-5', 2],
    ['8888', 'WAG-12', 1]
  ]);
});

test('similar fault description search surfaces all affected locomotives', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'pantograph not raising', [], env.sets);
  assert.equal(res.total, 2); // "Pantograph fault" (12345) + "Pantograph not raising" (5432)
  assert.match(res.answer, /12345 \(WAP-7\)/);
  assert.match(res.answer, /5432 \(WAG-9\)/);
});
