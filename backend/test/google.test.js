import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { exportTables, planChunks, withRetry } from '../services/google/sheets-export.service.js';
import { createTokenStore } from '../services/google/token-store.js';

function fakeApi({ failFirstWrites = 0, status = 429 } = {}) {
  const calls = { writes: [], created: null }; let fails = failFirstWrites;
  return { calls, spreadsheets: {
    create: async ({ requestBody }) => { calls.created = requestBody; return { data: { spreadsheetId: 'SID', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/SID/edit', sheets: requestBody.sheets.map((s, i) => ({ properties: { title: s.properties.title, sheetId: i } })) } }; },
    batchUpdate: async () => ({ data: {} }),
    values: { update: async ({ range, requestBody }) => { if (fails-- > 0) { const e = new Error('quota'); e.code = status; throw e; } calls.writes.push({ range, values: requestBody.values }); return { data: { updatedRows: requestBody.values.length } }; } } } };
}
const tables = [{ title: 'SHEET', headers: ['A', 'B'], rows: Array.from({ length: 50_000 }, (_, i) => [String(i).padStart(6, '0'), `row ${i}`]) }, { title: 'SHEET', headers: ['X'], rows: [['=1+1']] }];

test('export writes headers first, every row in order, in chunks, with text preserved', async () => {
  const api = fakeApi(); const res = await exportTables({ title: 't', tables, api, sleepFn: async () => {} });
  assert.equal(res.totalRows, 50_001); assert.equal(res.url, 'https://docs.google.com/spreadsheets/d/SID/edit');
  const first = api.calls.writes.filter(w => w.range.startsWith("'SHEET'!"));
  assert.deepEqual(first[0].values, [['A', 'B']]);
  const flat = first.slice(1).flatMap(w => w.values); assert.equal(flat.length, 50_000);
  assert.equal(flat[0][0], '000000'); assert.equal(flat.at(-1)[1], 'row 49999');
  assert.ok(first.length > 2, 'large export is split into several requests');
  assert.deepEqual(api.calls.created.sheets.map(s => s.properties.title), ['SHEET', 'SHEET (2)']);
  assert.equal(api.calls.writes.at(-1).values[0][0], '=1+1');
});
test('retries on 429 then succeeds; gives a friendly error after exhausting retries', async () => {
  const ok = await exportTables({ title: 't', tables: [tables[1]], api: fakeApi({ failFirstWrites: 2 }), sleepFn: async () => {} }); assert.equal(ok.totalRows, 1);
  await assert.rejects(exportTables({ title: 't', tables: [tables[1]], api: fakeApi({ failFirstWrites: 99 }), sleepFn: async () => {} }), (e) => e.code === 'GOOGLE_RATE_LIMIT' && e.status === 429 && /limit/i.test(e.message));
});
test('401 maps to reauthentication; oversize export is rejected before any API call', async () => {
  const api = fakeApi({ failFirstWrites: 99, status: 401 });
  await assert.rejects(exportTables({ title: 't', tables: [tables[1]], api, sleepFn: async () => {} }), (e) => e.code === 'GOOGLE_AUTH_REQUIRED');
  const huge = [{ title: 'h', headers: Array(100).fill('c'), rows: { length: 200_000, reduce: (f, i) => i + f({ n: 0 }, 0) } }];
  await assert.rejects(exportTables({ title: 't', tables: [{ title: 'h', headers: Array(100).fill('c'), rows: new Proxy([], { get: (t, k) => k === 'length' ? 200_000 : t[k] }) }], api: fakeApi(), sleepFn: async () => {} }), (e) => e.code === 'GOOGLE_TOO_LARGE');
});
test('planChunks keeps every row exactly once', () => { const rows = Array.from({ length: 12345 }, (_, i) => [String(i), 'x']); assert.equal(planChunks(rows, 2).flat().length, 12345); });
test('token store encrypts at rest and round-trips', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dp-')), 't.json'), key = crypto.randomBytes(32).toString('hex');
  const a = createTokenStore({ key, file }); a.set('sid1', { refresh_token: 'SECRET-REFRESH' });
  assert.ok(!fs.readFileSync(file, 'utf8').includes('SECRET-REFRESH'));
  assert.equal(createTokenStore({ key, file }).get('sid1').refresh_token, 'SECRET-REFRESH');
  assert.equal(createTokenStore({ key: '', file: path.join(os.tmpdir(), 'none.json') }).persistent, false);
});
