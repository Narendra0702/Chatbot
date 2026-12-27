import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parseWorkbook } from '../services/excel.service.js';
import { createDatasetStore } from '../services/indexing.service.js';
import { createResultSets, queryResultSet, parseGridParams } from '../services/results.service.js';
import { answerQuestion } from '../services/rag.service.js';
import { pageAggregate } from '../services/aggregate.service.js';
import { buildBooleanAst, detectContradictions, formatAst } from '../services/boolean.service.js';

const H = ['Loco No.', 'Loco Class', 'Fault Code', 'Fault Description', 'Location', 'Zone', 'Shed'];

function makeEnv() {
  const rowsA = [
    // 1001 (WAP-7): ONLY emergency braking (2 rows, NCR)
    ['1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
    ['1001', 'WAP-7', 'F01', 'Emergency braking', 'Kanpur Central', 'NCR', 'GZB'],
    // 1002 (WAP-7): both pantograph AND earth fault (NCR)
    ['1002', 'WAP-7', 'F02', 'Pantograph fault', 'Kanpur Central', 'NCR', 'GZB'],
    ['1002', 'WAP-7', 'F08', 'Earth fault', 'Kanpur Central', 'NCR', 'GZB'],
    // 1003 (WAP-7): earth fault, NO pantograph fault (SR / Chennai Central) + 1 EB in Chennai Central
    ['1003', 'WAP-7', 'F08', 'Earth fault', 'Chennai Central', 'SR', 'ED'],
    ['1003', 'WAP-7', 'F01', 'Emergency brake application', 'Chennai Central', 'SR', 'ED'],
    // 2001 (WAG-9): earth fault, NO pantograph fault (WCR)
    ['2001', 'WAG-9', 'F08', 'Earth fault', 'Itarsi Jn', 'WCR', 'ET'],
    // 3001 (WAP-5): pantograph fault only (CR) -> CR has ZERO emergency braking faults!
    ['3001', 'WAP-5', 'F02', 'Pantograph fault', 'Nagpur Jn', 'CR', 'AQ']
  ];
  const rowsB = [
    // Duplicate row for 1001 in second file + another WCR non-EB row
    ['1001', 'WAP-7', 'F01', 'Emergency brake application', 'Kanpur Central', 'NCR', 'GZB'],
    ['4001', 'WAG-12', 'F03', 'Traction motor overheating', 'Itarsi Jn', 'WCR', 'ET']
  ];
  const book = (rows) => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, ...rows]), 'Faults');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  };
  const store = createDatasetStore();
  store.add(parseWorkbook(book(rowsA), 'a.xlsx'));
  store.add(parseWorkbook(book(rowsB), 'b.xlsx'));
  const sets = createResultSets(store);
  return { store, sets, ds: () => store.get() };
}

test('unit: AST operator precedence (AND binds tighter than OR, parentheses override)', () => {
  const e = (k) => ({ kind: 'ENTITY', entity: { label: 'Loco Class', key: k, display: k, role: 'class' } });
  const op = (o) => ({ kind: 'OP', op: o });
  // A AND B OR C => (A AND B) OR C
  const r1 = buildBooleanAst([e('A'), op('AND'), e('B'), op('OR'), e('C')]);
  assert.equal(r1.error, null);
  assert.equal(formatAst(r1.ast), '((Loco Class=A AND Loco Class=B) OR Loco Class=C)');
  // A AND (B OR C) => (A AND (B OR C))
  const r2 = buildBooleanAst([e('A'), op('AND'), op('LPAREN'), e('B'), op('OR'), e('C'), op('RPAREN')]);
  assert.equal(r2.error, null);
  assert.equal(formatAst(r2.ast), '(Loco Class=A AND (Loco Class=B OR Loco Class=C))');
  // NEITHER A NOR B => (NOT(A) AND NOT(B))
  const r3 = buildBooleanAst([op('NEITHER'), e('A'), op('NOR'), e('B')]);
  assert.equal(r3.error, null);
  assert.equal(formatAst(r3.ast), '(NOT(Loco Class=A) AND NOT(Loco Class=B))');
  // Malformed expression rejected safely
  const bad = buildBooleanAst([op('LPAREN'), e('A')]);
  assert.ok(bad.error);
  assert.equal(bad.ast, null);

  // Nested AND/OR + multiple NOTs + EXCEPT combined with OR
  const nested = buildBooleanAst([op('LPAREN'), e('A'), op('OR'), e('B'), op('RPAREN'), op('AND'), op('NOT'), e('C'), op('AND'), op('NOT'), e('D')]);
  assert.equal(nested.error, null);
  assert.equal(formatAst(nested.ast), '(((Loco Class=A OR Loco Class=B) AND NOT(Loco Class=C)) AND NOT(Loco Class=D))');
  const exOr = buildBooleanAst([e('A'), op('EXCEPT'), e('B'), op('OR'), e('C')]);
  assert.equal(exOr.error, null);
  assert.equal(formatAst(exOr.ast), '((Loco Class=A AND NOT(Loco Class=B)) OR Loco Class=C)');
});

test('per-clause negation: no pantograph faults but have earth faults', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locos have no pantograph faults but have earth faults?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // 1003 and 2001 have earth faults and NO pantograph faults (1002 has both so excluded!)
  assert.deepEqual(p.rows.map((r) => r.v[0]).sort(), ['1003', '2001']);
});

test('exclusive condition: locos with ONLY emergency braking faults', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locos have only emergency braking faults?', [], env.sets);
  assert.equal(res.aggregate.mode, 'fleet');
  const p = pageAggregate(env.sets.getAggregate(res.aggregate.id), {});
  // 1001 has ONLY EB faults (across 2 files); 1003 has EB + Earth so excluded!
  assert.deepEqual(p.rows.map((r) => r.v[0]), ['1001']);
});

test('exclusion + zero-count handling: zones excluding SR with EB < 5 times & zero EB zones', async () => {
  const env = makeEnv();
  const ex = await answerQuestion(env.store, 'Show zones excluding SR where emergency braking occurred less than 5 times.', [], env.sets);
  assert.equal(ex.aggregate.mode, 'zone');
  const pEx = pageAggregate(env.sets.getAggregate(ex.aggregate.id), {});
  const zonesEx = pEx.rows.map((r) => [r.v[0], r.v[2]]);
  assert.ok(!zonesEx.some(([z]) => z === 'SR'));
  assert.ok(zonesEx.some(([z, n]) => z === 'NCR' && n === 3));
  assert.ok(zonesEx.some(([z, n]) => z === 'WCR' && n === 0));
  assert.ok(zonesEx.some(([z, n]) => z === 'CR' && n === 0));

  const zero = await answerQuestion(env.store, 'Which zones had zero emergency braking faults?', [], env.sets);
  assert.equal(zero.aggregate.mode, 'zone');
  const pZero = pageAggregate(env.sets.getAggregate(zero.aggregate.id), {});
  assert.deepEqual(pZero.rows.map((r) => r.v[0]).sort(), ['CR', 'WCR']);
});

test('other exclusions: classes excluding WAG-9, zones other than SR and NCR, locos without pantograph', async () => {
  const env = makeEnv();
  const clsEx = await answerQuestion(env.store, 'Show all classes excluding WAG-9.', [], env.sets);
  assert.equal(clsEx.aggregate.mode, 'classes');
  const pCls = pageAggregate(env.sets.getAggregate(clsEx.aggregate.id), {});
  assert.ok(!pCls.rows.some((r) => r.v[0] === 'WAG-9'));
  assert.ok(pCls.rows.some((r) => r.v[0] === 'WAP-7'));

  const zOther = await answerQuestion(env.store, 'Show zones other than SR and NCR.', [], env.sets);
  assert.equal(zOther.aggregate.mode, 'zone');
  const pZ = pageAggregate(env.sets.getAggregate(zOther.aggregate.id), {});
  assert.deepEqual(pZ.rows.map((r) => r.v[0]).sort(), ['CR', 'WCR']);

  const noPanto = await answerQuestion(env.store, 'Locomotives without pantograph faults', [], env.sets);
  assert.equal(noPanto.aggregate.mode, 'fleet');
  const pNp = pageAggregate(env.sets.getAggregate(noPanto.aggregate.id), {});
  assert.ok(!pNp.rows.some((r) => r.v[0] === '1002' || r.v[0] === '3001'));
  assert.ok(pNp.rows.some((r) => r.v[0] === '1001'));
});

test('mixed Boolean expression: all faults except emergency braking, but include it if it happened in Chennai', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Show all faults except emergency braking, but include it if it happened in Chennai.', [], env.sets);
  assert.ok(res.resultSetId);
  const grid = queryResultSet(env.sets.get(res.resultSetId), env.ds(), parseGridParams({ pageSize: 'all' }));
  // Should exclude the 3 NCR EB rows for 1001, but keep the 1 Chennai EB row for 1003 + all 6 non-EB rows = 7 rows
  assert.equal(grid.filteredTotal, 7);
  assert.ok(grid.rows.some((r) => r.v[0] === '1003' && r.v[3] === 'Emergency brake application'));
  assert.ok(!grid.rows.some((r) => r.v[0] === '1001'));
});

test('unsupported home-zone metadata explains why it cannot be evaluated', async () => {
  const env = makeEnv();
  const res = await answerQuestion(env.store, 'Which locos have never reported a fault outside their home zone?', [], env.sets);
  assert.equal(res.intent, 'clarify');
  assert.match(res.answer, /home zone/i);
});

test('contradiction detection vs valid empty results vs empty dataset vs missing columns', async () => {
  const env = makeEnv();
  const c1 = await answerQuestion(env.store, 'How many WAP-7 locos are in the WAG-9 class?', [], env.sets);
  assert.equal(c1.total, 0);
  assert.match(c1.answer, /Contradictory conditions/i);

  const c2 = await answerQuestion(env.store, 'Show faults at "Chennai Central" and "Kanpur Central".', [], env.sets);
  assert.equal(c2.total, 0);
  assert.match(c2.answer, /Contradictory conditions/i);

  const c3 = await answerQuestion(env.store, 'Show faults occurred more than 100 times and less than 10 times.', [], env.sets);
  assert.equal(c3.total, 0);
  assert.match(c3.answer, /Contradictory conditions/i);

  // Direct contradiction unit check: X AND NOT X
  const ent = { label: 'Zone', key: 'sr', display: 'SR', role: 'zone' };
  const parsed = buildBooleanAst([{ kind: 'ENTITY', entity: ent }, { kind: 'OP', op: 'AND' }, { kind: 'OP', op: 'NOT' }, { kind: 'ENTITY', entity: ent }]);
  assert.ok(detectContradictions(parsed.ast).length >= 1);

  // Valid empty result (not a contradiction)
  const validEmpty = await answerQuestion(env.store, 'WAP-7 faults in WCR', [], env.sets);
  assert.equal(validEmpty.total, 0);
  assert.doesNotMatch(validEmpty.answer, /Contradictory/i);

  // Empty dataset
  const emptyStore = createDatasetStore();
  const emptyRes = await answerQuestion(emptyStore, 'Which locos have no pantograph faults?', [], createResultSets(emptyStore));
  assert.match(emptyRes.answer, /Upload an Excel workbook first/);

  // Missing fault column (zones excluding SR still works on Zone + Loco No. columns)
  const wbNoFault = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wbNoFault, XLSX.utils.aoa_to_sheet([['Loco No.', 'Zone'], ['1001', 'NCR'], ['1002', 'SR']]), 'S');
  const s2 = createDatasetStore();
  s2.add(parseWorkbook(XLSX.write(wbNoFault, { type: 'buffer', bookType: 'xlsx' }), 'nofault.xlsx'));
  const mf = await answerQuestion(s2, 'Show zones excluding SR', [], createResultSets(s2));
  assert.equal(mf.aggregate.mode, 'zone');
  assert.equal(mf.total, 1);

  // Single-entity vs multi-entity OR + normalized fault aliases ("emergency brake application" & "emergency braking")
  const singleEnt = await answerQuestion(env.store, 'WAP-7', [], env.sets);
  assert.equal(singleEnt.total, 7);
  const multiOr = await answerQuestion(env.store, 'WAP-7 or WAG-9', [], env.sets);
  assert.equal(multiOr.total, 8);
});
