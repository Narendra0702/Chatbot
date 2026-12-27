import { compact, collator, stemHay, phraseNeedle } from './text.service.js';
import { parseCellDate, monthKey, monthDisplay, dayIndex, dayString } from './date.service.js';
import { FAULT_CONCEPTS } from '../config/semantics.config.js';

/**
 * Aggregations over a set of matched records (global positions). Every count is computed from the records; nothing is
 * estimated. Columns are found through schema roles, so any header wording works as long as the sheet has a
 * locomotive-id / fault-description / fault-code style column.
 *
 *  single_loco  one locomotive: its faults grouped by fault (count + share), most frequent first
 *  fleet        one row per locomotive: total faults, class, shed/zone, top recurring fault, most faults first
 *  faults       the selected records grouped by fault (fleet-wide frequency)
 */
const pct = (n, total) => (total ? Math.round((n / total) * 1000) / 10 : 0);
const top = (map) => { let best = null; for (const [k, n] of map) if (!best || n > best[1] || (n === best[1] && collator.compare(k, best[0]) < 0)) best = [k, n]; return best ? best[0] : ''; };
const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1);

function cell(ds, i, role) {
  const sheet = ds.sheetOf(i), col = sheet.roles[role];
  return col === undefined ? '' : String(ds.records[i][sheet.columns[col].key || sheet.columns[col].label] ?? '').trim();
}
function labelFor(ds, indexes, role) {
  const seen = new Set();
  for (const i of indexes) { const sheet = ds.sheetOf(i); if (seen.has(sheet)) continue; seen.add(sheet); const col = sheet.roles[role]; if (col !== undefined) return sheet.columns[col].label; }
  return null;
}

/** Share of DISTINCT fault descriptions over the whole sheet column (low = a repeating category such as "Pantograph fault"). Cached per sheet. */
function textRepeatRatio(ds, sheet) {
  if (sheet._textRatio === undefined) {
    const col = sheet.roles.faultText, seen = new Set(), n = Math.min(sheet.count, 20000);
    for (let i = 0; i < n; i++) seen.add(compact(ds.records[sheet.start + i][sheet.columns[col].key || sheet.columns[col].label]));
    sheet._textRatio = n ? seen.size / n : 1;
  }
  return sheet._textRatio;
}

/**
 * Decide whether faults are grouped by description or by code: the description when it behaves like a category
 * (repeats), otherwise the code. Judged on the whole sheet, not on the few rows of one locomotive.
 */
function faultKinds(ds, indexes) {
  const rows = new Map();
  for (const i of indexes) { const s = ds.sheetOf(i); rows.set(s, (rows.get(s) || 0) + 1); }
  const votes = { text: 0, code: 0 };
  for (const [sheet, n] of rows) {
    const hasText = sheet.roles.faultText !== undefined, hasCode = sheet.roles.faultCode !== undefined;
    const kind = hasText && (!hasCode || textRepeatRatio(ds, sheet) <= 0.5) ? 'text' : hasCode ? 'code' : hasText ? 'text' : null;
    if (kind) votes[kind] += n;
  }
  const primary = votes.text >= votes.code && votes.text > 0 ? 'text' : votes.code > 0 ? 'code' : null;
  if (!primary) return null;
  const pRole = primary === 'text' ? 'faultText' : 'faultCode', sRole = primary === 'text' ? 'faultCode' : 'faultText';
  const pLabel = labelFor(ds, indexes, pRole), sLabel = labelFor(ds, indexes, sRole);
  return { pRole, sRole, pLabel, sLabel: sLabel && sLabel !== pLabel ? sLabel : null };
}
const faultOf = (ds, i, k) => cell(ds, i, k.pRole) || cell(ds, i, k.sRole);

export function aggregate(ds, indexes, { mode, dir = 'desc', limit = null, faultLimit = null, countFilter = null, paretoPct = null, excludeIndexes = null, sortByDistinct = false, filterByDistinct = false, wantsAvg = false, sortByCount = false, windowDays = 7, splitDate = null, includeLocos = null, excludeLocos = null, segCounts = null, compoundLocoFilter = null, sortByRole = null, allIndexes = null, sheets = null, excludeKeys = null, includeZero = false }) {
  const kinds = faultKinds(ds, indexes);
  const sign = dir === 'asc' ? 1 : -1;
  if (mode === 'fleet') return fleet(ds, indexes, kinds, sign, limit, { faultLimit, countFilter, sortByDistinct, filterByDistinct, includeLocos, excludeLocos, segCounts, compoundLocoFilter, sortByRole });
  if (mode === 'multi_zone_locos') return multiZoneLocos(ds, indexes, sign, limit);
  if (mode === 'multi_loc_fault') return multiLocFault(ds, indexes, kinds, sign, limit);
  if (mode === 'class_outliers') return classOutliers(ds, indexes, kinds, sign, limit);
  if (mode === 'zone_anomalies') return zoneAnomalies(ds, indexes, allIndexes || indexes, kinds, sign, limit);
  if (mode === 'serious_faults') return seriousFaults(ds, indexes, kinds, sign, limit);
  if (mode === 'duplicate_records') return duplicateRecords(ds, indexes, kinds, sign, limit);
  if (mode === 'conflicting_locos') return conflictingLocos(ds, indexes, sign, limit);
  if (mode === 'missing_columns') return missingColumns(ds, sheets || ds.sheets, sign, limit);
  if (mode === 'overall_summary') return overallSummary(ds, sheets || ds.sheets);
  if (mode === 'classes' || mode === 'zone' || mode === 'division' || mode === 'shed' || mode === 'location') {
    const role = mode === 'classes' ? 'class' : mode;
    return byRole(ds, indexes, kinds, sign, limit, { role, mode, countFilter, sortByDistinct, wantsAvg, allIndexes, excludeKeys, includeZero });
  }
  if (mode === 'monthly') return monthly(ds, indexes, kinds, sign, limit, { sortByCount });
  if (mode === 'repeated_window') return repeatedWindow(ds, indexes, kinds, sign, limit, windowDays);
  if (mode === 'zone_mom') return zoneMom(ds, indexes, sign, limit);
  if (mode === 'consecutive_days') return consecutiveDays(ds, indexes, kinds, sign, limit);
  if (mode === 'mtbf') return mtbf(ds, indexes, sign, limit);
  if (mode === 'before_after') return beforeAfter(ds, indexes, kinds, splitDate);
  if (mode === 'shared_faults') {
    if (!kinds) { const e = new Error('No fault description or fault code column was detected in the selected sheets.'); e.code = 'NO_FAULT_COLUMN'; throw e; }
    return sharedFaults(ds, indexes, kinds, sign, limit);
  }
  if (mode === 'patterns') {
    if (!kinds) { const e = new Error('No fault description or fault code column was detected in the selected sheets.'); e.code = 'NO_FAULT_COLUMN'; throw e; }
    return identicalPatterns(ds, indexes, kinds, sign, limit);
  }
  if (!kinds) { const e = new Error('No fault description or fault code column was detected in the selected sheets.'); e.code = 'NO_FAULT_COLUMN'; throw e; }
  return byFault(ds, indexes, kinds, sign, limit, mode, { countFilter, paretoPct, excludeIndexes });
}

function byFault(ds, indexes, kinds, sign, limit, mode, { countFilter = null, paretoPct = null, excludeIndexes = null } = {}) {
  const excludedKeys = new Set();
  if (excludeIndexes?.length) {
    for (const i of excludeIndexes) {
      const p = cell(ds, i, kinds.pRole) || cell(ds, i, kinds.sRole);
      excludedKeys.add(compact(p) || '(blank)');
    }
  }
  const groups = new Map();
  for (const i of indexes) {
    const p = cell(ds, i, kinds.pRole) || cell(ds, i, kinds.sRole), key = compact(p) || '(blank)';
    if (excludedKeys.has(key)) continue;
    let g = groups.get(key); if (!g) groups.set(key, (g = { n: 0, idx: [], disp: new Map(), sec: new Map() }));
    g.n++; g.idx.push(i); bump(g.disp, p || '(blank)'); if (kinds.sLabel) { const s = cell(ds, i, kinds.sRole); if (s) bump(g.sec, s); }
  }
  const total = indexes.length;
  let list = [...groups.values()].map((g) => ({ ...g, p: top(g.disp), s: top(g.sec) }));
  if (countFilter) {
    if (countFilter.min !== null) list = list.filter((g) => g.n >= countFilter.min);
    if (countFilter.max !== null) list = list.filter((g) => g.n <= countFilter.max);
  }
  list.sort((a, b) => sign * (a.n - b.n) || collator.compare(a.p, b.p));
  let cumulativePct = null;
  if (paretoPct !== null && total > 0) {
    const target = (paretoPct / 100) * total;
    const picked = [];
    let running = 0;
    for (const g of list) {
      picked.push({ ...g, cum: pct(running + g.n, total) });
      running += g.n;
      if (running >= target) break;
    }
    list = picked;
    cumulativePct = pct(running, total);
  }
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [
    { label: kinds.pLabel, role: kinds.pRole },
    ...(kinds.sLabel ? [{ label: kinds.sLabel, role: kinds.sRole }] : []),
    { label: 'Occurrences', numeric: true },
    { label: 'Share %', numeric: true },
    ...(paretoPct !== null ? [{ label: 'Cumulative %', numeric: true }] : [])
  ];
  const rows = list.map((g) => [g.p, ...(kinds.sLabel ? [g.s] : []), g.n, pct(g.n, total), ...(paretoPct !== null ? [g.cum] : [])]);
  const filteredTotal = list.reduce((s, g) => s + g.n, 0);
  return { mode, columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: countFilter || excludedKeys.size ? filteredTotal : total, allRecords: total, totalGroups, cumulativePct, groupBy: kinds.pLabel, rowLabels: list.map((g) => g.p) };
}

function fleet(ds, indexes, kinds, sign, limit, { faultLimit = null, countFilter = null, sortByDistinct = false, filterByDistinct = false, includeLocos = null, excludeLocos = null, segCounts = null, compoundLocoFilter = null, sortByRole = null } = {}) {
  const groups = new Map(); let skipped = 0;
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'); if (!id) { skipped++; continue; }
    const key = `${compact(id)}|${compact(cell(ds, i, 'class'))}`;
    if (includeLocos && !includeLocos.has(key)) continue;
    if (excludeLocos && excludeLocos.has(key)) continue;
    let g = groups.get(key); if (!g) groups.set(key, (g = { key, id, n: 0, idx: [], cls: new Map(), shed: new Map(), zone: new Map(), division: new Map(), faults: new Map(), faultNames: new Map() }));
    g.n++; g.idx.push(i);
    for (const r of ['class', 'shed', 'zone', 'division']) { const v = cell(ds, i, r); if (v) bump(g[r === 'class' ? 'cls' : r], v); }
    if (kinds) {
      const f = faultOf(ds, i, kinds); if (f) { const fk = compact(f); const e = g.faults.get(fk) || { n: 0, disp: f }; e.n++; g.faults.set(fk, e); }
      const fn = cell(ds, i, 'faultText') || cell(ds, i, 'faultCode');
      if (fn) { const fnk = compact(fn); const e = g.faultNames.get(fnk) || { n: 0, disp: fn }; e.n++; g.faultNames.set(fnk, e); }
    }
  }
  const total = indexes.length - skipped;
  const labels = { loco: labelFor(ds, indexes, 'locoId'), class: labelFor(ds, indexes, 'class'), shed: labelFor(ds, indexes, 'shed'), zone: labelFor(ds, indexes, 'zone'), division: labelFor(ds, indexes, 'division') };
  let list = [...groups.values()].map((g) => {
    const faultList = [...g.faults.values()].sort((a, b) => b.n - a.n || collator.compare(a.disp, b.disp));
    const nameList = [...g.faultNames.values()].sort((a, b) => b.n - a.n || collator.compare(a.disp, b.disp));
    const shownNames = faultLimit ? nameList.slice(0, faultLimit) : nameList;
    return { ...g, distinctCount: g.faultNames.size || g.faults.size, topFault: faultList[0] || null, faultNames: shownNames.map((e) => `${e.disp} (${e.n})`).join(', ') };
  });
  if (countFilter) {
    const metric = (g) => filterByDistinct ? g.distinctCount : g.n;
    if (countFilter.min !== null) list = list.filter((g) => metric(g) >= countFilter.min);
    if (countFilter.max !== null) list = list.filter((g) => metric(g) <= countFilter.max);
  }
  if (compoundLocoFilter && segCounts) {
    list = list.filter((g) => g.n >= compoundLocoFilter.totalMin && (segCounts.get(g.key) || 0) <= compoundLocoFilter.segMax);
  }
  list.sort((a, b) => {
    if (sortByRole && ['zone', 'shed', 'division', 'class'].includes(sortByRole)) {
      const ra = top(a[sortByRole === 'class' ? 'cls' : sortByRole]), rb = top(b[sortByRole === 'class' ? 'cls' : sortByRole]);
      const cmp = collator.compare(ra, rb);
      if (cmp) return cmp;
    }
    return (sortByDistinct ? sign * (a.distinctCount - b.distinctCount) || sign * (a.n - b.n) : sign * (a.n - b.n)) || collator.compare(a.id, b.id);
  });
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: labels.loco, role: 'locoId' }];
  if (labels.class) columns.push({ label: labels.class, role: 'class' });
  columns.push({ label: 'Total Faults', numeric: true }, { label: 'Share %', numeric: true });
  if (sortByDistinct) columns.push({ label: 'Distinct Fault Types', numeric: true });
  if (kinds) columns.push({ label: 'Faults' }, { label: 'Top Recurring Fault' }, { label: 'Top Fault Count', numeric: true });
  for (const r of ['shed', 'zone', 'division']) if (labels[r]) columns.push({ label: labels[r], role: r });
  const rows = list.map((g) => [
    g.id, ...(labels.class ? [top(g.cls)] : []),
    g.n, pct(g.n, total),
    ...(sortByDistinct ? [g.distinctCount] : []),
    ...(kinds ? [g.faultNames, g.topFault ? g.topFault.disp : '', g.topFault ? g.topFault.n : 0] : []),
    ...['shed', 'zone', 'division'].filter((r) => labels[r]).map((r) => top(g[r]))
  ]);
  const filteredTotal = countFilter || includeLocos || excludeLocos || compoundLocoFilter ? list.reduce((s, g) => s + g.n, 0) : total;
  return { mode: 'fleet', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: filteredTotal, totalGroups, groupBy: labels.loco, skipped, rowLabels: list.map((g) => g.id) };
}

function byRole(ds, indexes, kinds, sign, limit, { role, mode, countFilter = null, sortByDistinct = false, wantsAvg = false, allIndexes = null, excludeKeys = null, includeZero = false }) {
  const groups = new Map(); let skipped = 0;
  const exSet = excludeKeys?.length ? new Set(excludeKeys) : null;
  if (includeZero && allIndexes?.length) {
    for (const i of allIndexes) {
      const val = cell(ds, i, role); if (!val) continue;
      const key = compact(val);
      if (exSet && exSet.has(key)) continue;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { disp: new Map(), n: 0, idx: [], locos: new Set(), faults: new Map(), distinctFaults: new Set() }));
      bump(g.disp, val);
    }
  }
  for (const i of indexes) {
    const val = cell(ds, i, role); if (!val) { skipped++; continue; }
    const key = compact(val);
    if (exSet && exSet.has(key)) continue;
    let g = groups.get(key); if (!g) groups.set(key, (g = { disp: new Map(), n: 0, idx: [], locos: new Set(), faults: new Map(), distinctFaults: new Set() }));
    g.n++; g.idx.push(i); bump(g.disp, val);
    const id = cell(ds, i, 'locoId'); if (id) g.locos.add(compact(id));
    if (kinds) {
      const f = faultOf(ds, i, kinds); if (f) { const fk = compact(f); const e = g.faults.get(fk) || { n: 0, disp: f }; e.n++; g.faults.set(fk, e); }
      const fn = cell(ds, i, 'faultText') || cell(ds, i, 'faultCode'); if (fn) g.distinctFaults.add(compact(fn));
    }
  }
  const total = indexes.length - skipped;
  const roleLabel = labelFor(ds, indexes, role) || role.charAt(0).toUpperCase() + role.slice(1);
  let list = [...groups.values()].map((g) => {
    const faultList = [...g.faults.values()].sort((a, b) => b.n - a.n || collator.compare(a.disp, b.disp));
    const locoCount = g.locos.size;
    const avg = locoCount ? Math.round((g.n / locoCount) * 100) / 100 : 0;
    return { ...g, valName: top(g.disp), locoCount, avg, distinctCount: g.distinctFaults.size || g.faults.size, topFault: faultList[0] || null };
  });
  if (countFilter) {
    if (countFilter.min !== null) list = list.filter((g) => g.n >= countFilter.min);
    if (countFilter.max !== null) list = list.filter((g) => g.n <= countFilter.max);
  }
  list.sort((a, b) => (sortByDistinct ? sign * (a.distinctCount - b.distinctCount) || sign * (a.n - b.n) : wantsAvg ? sign * (a.avg - b.avg) || sign * (a.n - b.n) : sign * (a.n - b.n)) || collator.compare(a.valName, b.valName));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [
    { label: roleLabel, ...(role === 'class' ? { role: 'class' } : {}) },
    { label: 'Locomotives', numeric: true },
    { label: 'Total Faults', numeric: true },
    { label: 'Share %', numeric: true },
    { label: 'Avg Faults / Loco', numeric: true },
    ...(sortByDistinct ? [{ label: 'Distinct Fault Types', numeric: true }] : []),
    ...(kinds ? [{ label: 'Top Recurring Fault' }, { label: 'Top Fault Count', numeric: true }] : [])
  ];
  const rows = list.map((g) => [
    g.valName, g.locoCount, g.n, pct(g.n, total), g.avg,
    ...(sortByDistinct ? [g.distinctCount] : []),
    ...(kinds ? [g.topFault ? g.topFault.disp : '', g.topFault ? g.topFault.n : 0] : [])
  ]);
  const filteredTotal = countFilter || exSet ? list.reduce((s, g) => s + g.n, 0) : total;
  return { mode, columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: filteredTotal, totalGroups, groupBy: roleLabel, skipped, rowLabels: list.map((g) => g.valName) };
}

function sharedFaults(ds, indexes, kinds, sign, limit) {
  const groups = new Map();
  for (const i of indexes) {
    const p = cell(ds, i, kinds.pRole) || cell(ds, i, kinds.sRole), key = compact(p) || '(blank)';
    const id = cell(ds, i, 'locoId'); if (!id) continue;
    const cls = cell(ds, i, 'class');
    const lk = `${compact(id)}|${compact(cls)}`;
    let g = groups.get(key); if (!g) groups.set(key, (g = { n: 0, idx: [], disp: new Map(), sec: new Map(), locos: new Map() }));
    g.n++; g.idx.push(i); bump(g.disp, p || '(blank)');
    if (kinds.sLabel) { const s = cell(ds, i, kinds.sRole); if (s) bump(g.sec, s); }
    if (!g.locos.has(lk)) g.locos.set(lk, cls ? `${id} (${cls})` : id);
  }
  let list = [...groups.values()].filter((g) => g.locos.size >= 2).map((g) => ({
    ...g, p: top(g.disp), s: top(g.sec), locoCount: g.locos.size, locoList: [...g.locos.values()].slice(0, 12).join(', ') + (g.locos.size > 12 ? ` (+${g.locos.size - 12} more)` : '')
  }));
  list.sort((a, b) => sign * (a.locoCount - b.locoCount) || sign * (a.n - b.n) || collator.compare(a.p, b.p));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: kinds.pLabel, role: kinds.pRole }, ...(kinds.sLabel ? [{ label: kinds.sLabel, role: kinds.sRole }] : []), { label: 'Locomotives', numeric: true }, { label: 'Occurrences', numeric: true }, { label: 'Affected Locomotives' }];
  const rows = list.map((g) => [g.p, ...(kinds.sLabel ? [g.s] : []), g.locoCount, g.n, g.locoList]);
  const total = list.reduce((s, g) => s + g.n, 0);
  return { mode: 'shared_faults', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: kinds.pLabel, rowLabels: list.map((g) => g.p) };
}

function identicalPatterns(ds, indexes, kinds, sign, limit) {
  const byLoco = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'); if (!id) continue;
    const cls = cell(ds, i, 'class');
    const lk = `${compact(id)}|${compact(cls)}`;
    let g = byLoco.get(lk); if (!g) byLoco.set(lk, (g = { label: cls ? `${id} (${cls})` : id, idx: [], faults: new Map() }));
    g.idx.push(i);
    const fn = cell(ds, i, 'faultText') || cell(ds, i, 'faultCode');
    if (fn) { const fk = compact(fn); if (fk && !g.faults.has(fk)) g.faults.set(fk, fn); }
  }
  const patterns = new Map();
  for (const g of byLoco.values()) {
    if (!g.faults.size) continue;
    const sorted = [...g.faults.entries()].sort((a, b) => collator.compare(a[0], b[0]));
    const sig = sorted.map(([k]) => k).join('|');
    let p = patterns.get(sig); if (!p) patterns.set(sig, (p = { pattern: sorted.map(([, d]) => d).join(', '), locos: [], idx: [] }));
    p.locos.push(g.label);
    for (const i of g.idx) p.idx.push(i);
  }
  let list = [...patterns.values()].filter((p) => p.locos.length >= 2);
  list.sort((a, b) => sign * (a.locos.length - b.locos.length) || sign * (a.idx.length - b.idx.length) || collator.compare(a.pattern, b.pattern));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: 'Fault Pattern' }, { label: 'Locomotives', numeric: true }, { label: 'Affected Locomotives' }, { label: 'Total Occurrences', numeric: true }];
  const rows = list.map((p) => [p.pattern, p.locos.length, p.locos.join(', '), p.idx.length]);
  const total = list.reduce((s, p) => s + p.idx.length, 0);
  return { mode: 'patterns', columns, rows, rowIndexes: list.map((p) => p.idx), totalRecords: total, totalGroups, groupBy: 'Fault Pattern', rowLabels: list.map((p) => p.pattern) };
}

function dateOf(ds, i) {
  const sheet = ds.sheetOf(i), col = sheet.roles.date;
  if (col === undefined) return null;
  return parseCellDate(ds.records[i][sheet.columns[col].key || sheet.columns[col].label]);
}

function ensureDateColumn(ds, indexes) {
  for (const i of indexes) if (ds.sheetOf(i).roles.date !== undefined) return;
  const e = new Error('No date/time column was detected in the selected sheets.'); e.code = 'NO_DATE_COLUMN'; throw e;
}

function monthly(ds, indexes, kinds, sign, limit, { sortByCount = false } = {}) {
  ensureDateColumn(ds, indexes);
  const groups = new Map(); let skipped = 0;
  for (const i of indexes) {
    const dt = dateOf(ds, i); if (!dt) { skipped++; continue; }
    const mk = monthKey(dt);
    let g = groups.get(mk); if (!g) groups.set(mk, (g = { mk, disp: monthDisplay(dt), n: 0, idx: [], locos: new Set(), faults: new Map() }));
    g.n++; g.idx.push(i);
    const id = cell(ds, i, 'locoId'); if (id) g.locos.add(compact(id));
    if (kinds) { const f = faultOf(ds, i, kinds); if (f) { const fk = compact(f); const e = g.faults.get(fk) || { n: 0, disp: f }; e.n++; g.faults.set(fk, e); } }
  }
  const total = indexes.length - skipped;
  let list = [...groups.values()].map((g) => {
    const faultList = [...g.faults.values()].sort((a, b) => b.n - a.n || collator.compare(a.disp, b.disp));
    return { ...g, locoCount: g.locos.size, topFault: faultList[0] || null };
  });
  list.sort((a, b) => sortByCount ? sign * (a.n - b.n) || collator.compare(a.mk, b.mk) : collator.compare(a.mk, b.mk));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: 'Month' }, { label: 'Locomotives', numeric: true }, { label: 'Total Faults', numeric: true }, { label: 'Share %', numeric: true }];
  if (kinds) columns.push({ label: 'Top Recurring Fault' }, { label: 'Top Fault Count', numeric: true });
  const rows = list.map((g) => [g.disp, g.locoCount, g.n, pct(g.n, total), ...(kinds ? [g.topFault ? g.topFault.disp : '', g.topFault ? g.topFault.n : 0] : [])]);
  return { mode: 'monthly', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: 'Month', skipped, rowLabels: list.map((g) => g.disp) };
}

function repeatedWindow(ds, indexes, kinds, sign, limit, windowDays = 7) {
  ensureDateColumn(ds, indexes);
  const byLocoFault = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), dt = dateOf(ds, i); if (!id || !dt) continue;
    const cls = cell(ds, i, 'class');
    const fault = kinds ? faultOf(ds, i, kinds) : 'Fault';
    if (!fault) continue;
    const key = `${compact(id)}|${compact(cls)}|${compact(fault)}`;
    let g = byLocoFault.get(key); if (!g) byLocoFault.set(key, (g = { id, cls, fault, events: [] }));
    g.events.push({ i, dt, di: dayIndex(dt) });
  }
  const list = [];
  for (const g of byLocoFault.values()) {
    if (g.events.length < 2) continue;
    g.events.sort((a, b) => a.dt - b.dt);
    let minGap = Infinity;
    const hitIdx = new Set();
    for (let k = 1; k < g.events.length; k++) {
      const gap = g.events[k].di - g.events[k - 1].di;
      if (gap <= windowDays) {
        if (gap < minGap) minGap = gap;
        hitIdx.add(g.events[k - 1].i);
        hitIdx.add(g.events[k].i);
      }
    }
    if (hitIdx.size >= 2) {
      list.push({ id: g.id, cls: g.cls, fault: g.fault, winCount: hitIdx.size, minGap, total: g.events.length, idx: [...hitIdx] });
    }
  }
  list.sort((a, b) => sign * (a.winCount - b.winCount) || a.minGap - b.minGap || collator.compare(a.id, b.id));
  const totalGroups = list.length; const sliced = limit ? list.slice(0, limit) : list;
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Repeated Fault' }, { label: `Occurrences (≤${windowDays}d)`, numeric: true }, { label: 'Min Gap (Days)', numeric: true }];
  const rows = sliced.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.fault, g.winCount, g.minGap]);
  const total = sliced.reduce((s, g) => s + g.winCount, 0);
  return { mode: 'repeated_window', columns, rows, rowIndexes: sliced.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: sliced.map((g) => g.id) };
}

function zoneMom(ds, indexes, sign, limit) {
  ensureDateColumn(ds, indexes);
  const allMonths = new Set();
  const byZone = new Map();
  for (const i of indexes) {
    const zone = cell(ds, i, 'zone'), dt = dateOf(ds, i); if (!zone || !dt) continue;
    const mk = monthKey(dt); allMonths.add(mk);
    const zk = compact(zone);
    let g = byZone.get(zk); if (!g) byZone.set(zk, (g = { zone, byMonth: new Map(), idxByMonth: new Map() }));
    g.byMonth.set(mk, (g.byMonth.get(mk) || 0) + 1);
    if (!g.idxByMonth.has(mk)) g.idxByMonth.set(mk, []);
    g.idxByMonth.get(mk).push(i);
  }
  const sortedMonths = [...allMonths].sort();
  if (sortedMonths.length < 2) {
    return { mode: 'zone_mom', columns: [{ label: 'Zone' }, { label: 'Note' }], rows: [], rowIndexes: [], totalRecords: 0, totalGroups: 0, groupBy: 'Zone', rowLabels: [], needsMoreMonths: true };
  }
  const prevMk = sortedMonths.at(-2), currMk = sortedMonths.at(-1);
  let list = [];
  for (const g of byZone.values()) {
    const prev = g.byMonth.get(prevMk) || 0, curr = g.byMonth.get(currMk) || 0, delta = curr - prev;
    if (delta > 0) {
      const chgPct = prev > 0 ? Math.round((delta / prev) * 1000) / 10 : 100;
      const idx = [...(g.idxByMonth.get(prevMk) || []), ...(g.idxByMonth.get(currMk) || [])];
      list.push({ zone: g.zone, prev, curr, delta, chgPct, idx });
    }
  }
  list.sort((a, b) => sign * (a.delta - b.delta) || collator.compare(a.zone, b.zone));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: 'Zone' }, { label: `${prevMk} Faults`, numeric: true }, { label: `${currMk} Faults`, numeric: true }, { label: 'Increase', numeric: true }, { label: 'Increase %', numeric: true }];
  const rows = list.map((g) => [g.zone, g.prev, g.curr, g.delta, g.chgPct]);
  const total = list.reduce((s, g) => s + g.curr, 0);
  return { mode: 'zone_mom', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: 'Zone', prevMk, currMk, rowLabels: list.map((g) => g.zone) };
}

function consecutiveDays(ds, indexes, kinds, sign, limit) {
  ensureDateColumn(ds, indexes);
  const byLocoFault = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), dt = dateOf(ds, i); if (!id || !dt) continue;
    const cls = cell(ds, i, 'class');
    const fault = kinds ? faultOf(ds, i, kinds) : 'Fault';
    if (!fault) continue;
    const key = `${compact(id)}|${compact(cls)}|${compact(fault)}`;
    let g = byLocoFault.get(key); if (!g) byLocoFault.set(key, (g = { id, cls, fault, byDay: new Map() }));
    const di = dayIndex(dt);
    if (!g.byDay.has(di)) g.byDay.set(di, { label: dayString(dt), idx: [] });
    g.byDay.get(di).idx.push(i);
  }
  const list = [];
  for (const g of byLocoFault.values()) {
    const days = [...g.byDay.keys()].sort((a, b) => a - b);
    if (days.length < 2) continue;
    let pairs = 0; const hitIdx = []; const hitDays = new Set();
    for (let k = 1; k < days.length; k++) {
      if (days[k] - days[k - 1] === 1) {
        pairs++;
        hitDays.add(g.byDay.get(days[k - 1]).label);
        hitDays.add(g.byDay.get(days[k]).label);
      }
    }
    if (pairs > 0) {
      for (const d of days) if (hitDays.has(g.byDay.get(d).label)) hitIdx.push(...g.byDay.get(d).idx);
      list.push({ id: g.id, cls: g.cls, fault: g.fault, pairs, dates: [...hitDays].slice(0, 6).join(', '), idx: hitIdx });
    }
  }
  list.sort((a, b) => sign * (a.pairs - b.pairs) || collator.compare(a.id, b.id));
  const totalGroups = list.length; const sliced = limit ? list.slice(0, limit) : list;
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Recurring Fault' }, { label: 'Consecutive Day Pairs', numeric: true }, { label: 'Dates' }];
  const rows = sliced.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.fault, g.pairs, g.dates]);
  const total = sliced.reduce((s, g) => s + g.idx.length, 0);
  return { mode: 'consecutive_days', columns, rows, rowIndexes: sliced.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: sliced.map((g) => g.id) };
}

function mtbf(ds, indexes, sign, limit) {
  ensureDateColumn(ds, indexes);
  const byLoco = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), dt = dateOf(ds, i); if (!id || !dt) continue;
    const cls = cell(ds, i, 'class');
    const key = `${compact(id)}|${compact(cls)}`;
    let g = byLoco.get(key); if (!g) byLoco.set(key, (g = { id, cls, events: [] }));
    g.events.push({ i, ms: dt.getTime() });
  }
  const list = [];
  for (const g of byLoco.values()) {
    if (g.events.length < 2) continue;
    g.events.sort((a, b) => a.ms - b.ms);
    let totalGapMs = 0;
    for (let k = 1; k < g.events.length; k++) totalGapMs += g.events[k].ms - g.events[k - 1].ms;
    const avgMs = totalGapMs / (g.events.length - 1);
    const avgHours = Math.round((avgMs / 3600000) * 10) / 10;
    const avgDays = Math.round((avgMs / 86400000) * 100) / 100;
    list.push({ id: g.id, cls: g.cls, count: g.events.length, avgHours, avgDays, idx: g.events.map((e) => e.i) });
  }
  list.sort((a, b) => sign * (a.avgDays - b.avgDays) || collator.compare(a.id, b.id));
  const totalGroups = list.length; const sliced = limit ? list.slice(0, limit) : list;
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Faults', numeric: true }, { label: 'Avg Gap (Days)', numeric: true }, { label: 'Avg Gap (Hours)', numeric: true }];
  const rows = sliced.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.count, g.avgDays, g.avgHours]);
  const total = sliced.reduce((s, g) => s + g.count, 0);
  return { mode: 'mtbf', columns, rows, rowIndexes: sliced.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: sliced.map((g) => g.id) };
}

function beforeAfter(ds, indexes, kinds, splitDate) {
  ensureDateColumn(ds, indexes);
  const splitDi = dayIndex(splitDate);
  const splitStr = dayString(splitDate);
  const buckets = [
    { label: `Before ${splitStr}`, n: 0, idx: [], locos: new Set(), faults: new Map() },
    { label: `On / After ${splitStr}`, n: 0, idx: [], locos: new Set(), faults: new Map() }
  ];
  let skipped = 0;
  for (const i of indexes) {
    const dt = dateOf(ds, i); if (!dt) { skipped++; continue; }
    const b = dayIndex(dt) < splitDi ? buckets[0] : buckets[1];
    b.n++; b.idx.push(i);
    const id = cell(ds, i, 'locoId'); if (id) b.locos.add(compact(id));
    if (kinds) { const f = faultOf(ds, i, kinds); if (f) { const fk = compact(f); const e = b.faults.get(fk) || { n: 0, disp: f }; e.n++; b.faults.set(fk, e); } }
  }
  const total = indexes.length - skipped;
  const columns = [{ label: 'Period' }, { label: 'Locomotives', numeric: true }, { label: 'Total Faults', numeric: true }, { label: 'Share %', numeric: true }, ...(kinds ? [{ label: 'Top Recurring Fault' }] : [])];
  const rows = buckets.map((b) => {
    const faultList = [...b.faults.values()].sort((a, b2) => b2.n - a.n || collator.compare(a.disp, b2.disp));
    return [b.label, b.locos.size, b.n, pct(b.n, total), ...(kinds ? [faultList[0] ? faultList[0].disp : ''] : [])];
  });
  return { mode: 'before_after', columns, rows, rowIndexes: buckets.map((b) => b.idx), totalRecords: total, totalGroups: 2, groupBy: 'Period', splitStr, skipped, rowLabels: buckets.map((b) => b.label) };
}

function multiZoneLocos(ds, indexes, sign, limit) {
  const byLoco = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), zone = cell(ds, i, 'zone');
    if (!id || !zone) continue;
    const cls = cell(ds, i, 'class');
    const key = `${compact(id)}|${compact(cls)}`;
    let g = byLoco.get(key); if (!g) byLoco.set(key, (g = { id, cls, zones: new Map(), idx: [] }));
    g.idx.push(i);
    const zk = compact(zone); if (!g.zones.has(zk)) g.zones.set(zk, zone);
  }
  let list = [...byLoco.values()].filter((g) => g.zones.size > 1);
  list.sort((a, b) => sign * (a.zones.size - b.zones.size) || sign * (a.idx.length - b.idx.length) || collator.compare(a.id, b.id));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Zones Count', numeric: true }, { label: 'Zones' }, { label: 'Total Faults', numeric: true }];
  const rows = list.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.zones.size, [...g.zones.values()].join(', '), g.idx.length]);
  const total = list.reduce((s, g) => s + g.idx.length, 0);
  return { mode: 'multi_zone_locos', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: list.map((g) => g.id) };
}

function multiLocFault(ds, indexes, kinds, sign, limit) {
  const byLocoFault = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), loc = cell(ds, i, 'location');
    if (!id || !loc) continue;
    const cls = cell(ds, i, 'class');
    const fault = kinds ? faultOf(ds, i, kinds) : cell(ds, i, 'faultText') || cell(ds, i, 'faultCode');
    if (!fault) continue;
    const key = `${compact(id)}|${compact(cls)}|${compact(fault)}`;
    let g = byLocoFault.get(key); if (!g) byLocoFault.set(key, (g = { id, cls, fault, locs: new Map(), idx: [] }));
    g.idx.push(i);
    const lk = compact(loc); if (!g.locs.has(lk)) g.locs.set(lk, loc);
  }
  let list = [...byLocoFault.values()].filter((g) => g.locs.size > 1);
  list.sort((a, b) => sign * (a.locs.size - b.locs.size) || sign * (a.idx.length - b.idx.length) || collator.compare(a.id, b.id));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Fault' }, { label: 'Locations Count', numeric: true }, { label: 'Locations' }, { label: 'Occurrences', numeric: true }];
  const rows = list.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.fault, g.locs.size, [...g.locs.values()].join(', '), g.idx.length]);
  const total = list.reduce((s, g) => s + g.idx.length, 0);
  return { mode: 'multi_loc_fault', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: list.map((g) => g.id) };
}

function classOutliers(ds, indexes, kinds, sign, limit) {
  const byLoco = new Map(), byClass = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'), cls = cell(ds, i, 'class');
    if (!id || !cls) continue;
    const ck = compact(cls), lk = `${compact(id)}|${ck}`;
    let g = byLoco.get(lk); if (!g) byLoco.set(lk, (g = { id, cls, ck, n: 0, idx: [], faults: new Map() }));
    g.n++; g.idx.push(i);
    if (kinds) { const f = faultOf(ds, i, kinds); if (f) { const fk = compact(f); const e = g.faults.get(fk) || { n: 0, disp: f }; e.n++; g.faults.set(fk, e); } }
    let cg = byClass.get(ck); if (!cg) byClass.set(ck, (cg = { locos: new Set(), n: 0 }));
    cg.locos.add(lk); cg.n++;
  }
  const classStats = new Map();
  for (const [ck, cg] of byClass) {
    const counts = [...cg.locos].map((lk) => byLoco.get(lk).n);
    const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
    const std = Math.sqrt(counts.reduce((a, c) => a + (c - avg) ** 2, 0) / counts.length);
    classStats.set(ck, { avg, std, locoCount: counts.length });
  }
  let list = [];
  for (const g of byLoco.values()) {
    const st = classStats.get(g.ck);
    if (!st || st.locoCount < 2) continue;
    const ratio = st.avg ? Math.round((g.n / st.avg) * 100) / 100 : 0;
    if (g.n > st.avg && (g.n >= st.avg * 1.5 || (st.std > 0 && g.n >= st.avg + st.std))) {
      const faultList = [...g.faults.values()].sort((a, b) => b.n - a.n);
      list.push({ ...g, classAvg: Math.round(st.avg * 10) / 10, ratio, topFault: faultList[0]?.disp || '' });
    }
  }
  list.sort((a, b) => sign * (a.ratio - b.ratio) || sign * (a.n - b.n) || collator.compare(a.id, b.id));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class') || 'Loco Class';
  const columns = [{ label: locoLabel, role: 'locoId' }, { label: clsLabel, role: 'class' }, { label: 'Total Faults', numeric: true }, { label: 'Class Avg', numeric: true }, { label: 'Ratio (× Avg)', numeric: true }, ...(kinds ? [{ label: 'Top Recurring Fault' }] : [])];
  const rows = list.map((g) => [g.id, g.cls, g.n, g.classAvg, g.ratio, ...(kinds ? [g.topFault] : [])]);
  const total = list.reduce((s, g) => s + g.n, 0);
  return { mode: 'class_outliers', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: list.map((g) => g.id) };
}

function zoneAnomalies(ds, indexes, allIndexes, kinds, sign, limit) {
  if (!kinds) { const e = new Error('No fault description or fault code column was detected in the selected sheets.'); e.code = 'NO_FAULT_COLUMN'; throw e; }
  const fleetCounts = new Map(), fleetTotal = allIndexes.length;
  for (const i of allIndexes) {
    const k = compact(faultOf(ds, i, kinds)) || '(blank)';
    fleetCounts.set(k, (fleetCounts.get(k) || 0) + 1);
  }
  const groups = new Map(), selTotal = indexes.length;
  for (const i of indexes) {
    const p = faultOf(ds, i, kinds), key = compact(p) || '(blank)';
    let g = groups.get(key); if (!g) groups.set(key, (g = { key, disp: new Map(), n: 0, idx: [] }));
    g.n++; g.idx.push(i); bump(g.disp, p || '(blank)');
  }
  let list = [...groups.values()].map((g) => {
    const selShare = pct(g.n, selTotal);
    const fltShare = pct(fleetCounts.get(g.key) || 0, fleetTotal);
    const ratio = fltShare > 0 ? Math.round((selShare / fltShare) * 100) / 100 : 1;
    return { ...g, p: top(g.disp), selShare, fltShare, ratio, unusual: selShare >= fltShare * 1.5 || selShare >= 35 };
  });
  list.sort((a, b) => sign * (a.ratio - b.ratio) || sign * (a.n - b.n) || collator.compare(a.p, b.p));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: kinds.pLabel, role: kinds.pRole }, { label: 'Occurrences', numeric: true }, { label: 'Zone Share %', numeric: true }, { label: 'Fleet Share %', numeric: true }, { label: 'Spike Ratio', numeric: true }];
  const rows = list.map((g) => [g.p, g.n, g.selShare, g.fltShare, g.ratio]);
  return { mode: 'zone_anomalies', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: selTotal, totalGroups, groupBy: kinds.pLabel, unusualCount: list.filter((g) => g.unusual).length, rowLabels: list.map((g) => g.p) };
}

const SERIOUS_IDS = new Set(['emergency-braking', 'overheating', 'earth-fault', 'brake-failure', 'over-current', 'low-oil-pressure', 'communication-failure', 'vcb-trip', 'axle-box']);
const SERIOUS_CONCEPTS = FAULT_CONCEPTS.filter((c) => SERIOUS_IDS.has(c.id));

function seriousFaults(ds, indexes, kinds, sign, limit) {
  const byLoco = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'); if (!id) continue;
    const text = `${cell(ds, i, 'faultText')} ${cell(ds, i, 'faultCode')}`;
    const hay = stemHay(text);
    if (!hay) continue;
    const matched = SERIOUS_CONCEPTS.filter((c) => c.expandStems.some((st) => hay.includes(phraseNeedle(st))));
    if (!matched.length) continue;
    const cls = cell(ds, i, 'class'), lk = `${compact(id)}|${compact(cls)}`;
    let g = byLoco.get(lk); if (!g) byLoco.set(lk, (g = { id, cls, types: new Map(), idx: [] }));
    g.idx.push(i);
    for (const c of matched) g.types.set(c.id, c.label);
  }
  let list = [...byLoco.values()].filter((g) => g.types.size >= 2);
  list.sort((a, b) => sign * (a.types.size - b.types.size) || sign * (a.idx.length - b.idx.length) || collator.compare(a.id, b.id));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const clsLabel = labelFor(ds, indexes, 'class');
  const columns = [{ label: locoLabel, role: 'locoId' }, ...(clsLabel ? [{ label: clsLabel, role: 'class' }] : []), { label: 'Serious Fault Types', numeric: true }, { label: 'Serious Occurrences', numeric: true }, { label: 'Serious Faults' }];
  const rows = list.map((g) => [g.id, ...(clsLabel ? [g.cls] : []), g.types.size, g.idx.length, [...g.types.values()].join(', ')]);
  const total = list.reduce((s, g) => s + g.idx.length, 0);
  return { mode: 'serious_faults', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: list.map((g) => g.id) };
}

function duplicateRecords(ds, indexes, kinds, sign, limit) {
  const groups = new Map();
  for (const i of indexes) {
    const sheet = ds.sheetOf(i);
    const vals = sheet.columns.map((c) => String(ds.records[i][c.key || c.label] ?? '').trim());
    const sig = vals.map((v) => v.toLowerCase()).join('\u0001');
    let g = groups.get(sig);
    if (!g) {
      const loco = cell(ds, i, 'locoId'), fault = kinds ? faultOf(ds, i, kinds) : vals.find(Boolean) || '', loc = cell(ds, i, 'location'), dt = cell(ds, i, 'date');
      groups.set(sig, (g = { loco, fault, loc, dt, idx: [], sources: [] }));
    }
    g.idx.push(i);
    if (g.sources.length < 5) g.sources.push(`${sheet.file}/${sheet.name}#${ds.records[i]._source.row}`);
  }
  let list = [...groups.values()].filter((g) => g.idx.length >= 2);
  list.sort((a, b) => sign * (a.idx.length - b.idx.length) || collator.compare(a.loco, b.loco));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: 'Loco No.', role: 'locoId' }, { label: 'Fault' }, { label: 'Location' }, { label: 'Date' }, { label: 'Duplicate Count', numeric: true }, { label: 'Sample Rows' }];
  const rows = list.map((g) => [g.loco || '—', g.fault || '—', g.loc || '—', g.dt || '—', g.idx.length, g.sources.join(', ') + (g.idx.length > 5 ? ` (+${g.idx.length - 5} more)` : '')]);
  const total = list.reduce((s, g) => s + g.idx.length, 0);
  return { mode: 'duplicate_records', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: 'Duplicate Record', rowLabels: list.map((g) => g.loco || g.fault) };
}

function conflictingLocos(ds, indexes, sign, limit) {
  const byLoco = new Map();
  for (const i of indexes) {
    const id = cell(ds, i, 'locoId'); if (!id) continue;
    const key = compact(id);
    let g = byLoco.get(key); if (!g) byLoco.set(key, (g = { id, cls: new Set(), shed: new Set(), zone: new Set(), idx: [] }));
    g.idx.push(i);
    const c = cell(ds, i, 'class'); if (c) g.cls.add(c);
    const s = cell(ds, i, 'shed'); if (s) g.shed.add(s);
    const z = cell(ds, i, 'zone'); if (z) g.zone.add(z);
  }
  let list = [];
  for (const g of byLoco.values()) {
    const conflicts = [], details = [];
    if (g.cls.size > 1) { conflicts.push('Multiple Classes'); details.push(`Classes: ${[...g.cls].join(' vs ')}`); }
    if (g.shed.size > 1) { conflicts.push('Multiple Sheds'); details.push(`Sheds: ${[...g.shed].join(' vs ')}`); }
    if (g.zone.size > 1) { conflicts.push('Multiple Zones'); details.push(`Zones: ${[...g.zone].join(' vs ')}`); }
    if (conflicts.length) list.push({ id: g.id, types: conflicts.join('; '), details: details.join(' | '), n: g.idx.length, conflictCount: conflicts.length, idx: g.idx });
  }
  list.sort((a, b) => sign * (a.conflictCount - b.conflictCount) || sign * (a.n - b.n) || collator.compare(a.id, b.id));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const locoLabel = labelFor(ds, indexes, 'locoId') || 'Loco No.';
  const columns = [{ label: locoLabel, role: 'locoId' }, { label: 'Conflict Type' }, { label: 'Conflicting Values' }, { label: 'Records', numeric: true }];
  const rows = list.map((g) => [g.id, g.types, g.details, g.n]);
  const total = list.reduce((s, g) => s + g.n, 0);
  return { mode: 'conflicting_locos', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: locoLabel, rowLabels: list.map((g) => g.id) };
}

function missingColumns(ds, sheets, sign, limit) {
  let list = [];
  for (const sheet of sheets) {
    for (const col of sheet.columns) {
      const missIdx = [];
      for (let k = 0; k < sheet.count; k++) {
        const i = sheet.start + k;
        const v = ds.records[i][col.key || col.label];
        if (v === '' || v == null || String(v).trim() === '') missIdx.push(i);
      }
      if (missIdx.length) {
        list.push({ col: col.label || `(Column ${col.letter})`, sheet: `${sheet.file} / ${sheet.name}`, missing: missIdx.length, total: sheet.count, pct: pct(missIdx.length, sheet.count), idx: missIdx });
      }
    }
  }
  list.sort((a, b) => sign * (a.missing - b.missing) || collator.compare(a.col, b.col));
  const totalGroups = list.length; if (limit) list = list.slice(0, limit);
  const columns = [{ label: 'Column' }, { label: 'File / Worksheet' }, { label: 'Missing Cells', numeric: true }, { label: 'Total Rows', numeric: true }, { label: 'Missing %', numeric: true }];
  const rows = list.map((g) => [g.col, g.sheet, g.missing, g.total, g.pct]);
  const total = list.reduce((s, g) => s + g.missing, 0);
  return { mode: 'missing_columns', columns, rows, rowIndexes: list.map((g) => g.idx), totalRecords: total, totalGroups, groupBy: 'Column', rowLabels: list.map((g) => g.col) };
}

function overallSummary(ds, sheets) {
  const allLocos = new Set(), allFaults = new Set();
  const rows = [], rowIndexes = [], rowLabels = [];
  let totalRows = 0;
  for (const sheet of sheets) {
    const locos = new Set(), faults = new Set(), idx = [];
    for (let k = 0; k < sheet.count; k++) {
      const i = sheet.start + k;
      idx.push(i);
      const id = cell(ds, i, 'locoId'); if (id) { const ck = compact(id); locos.add(ck); allLocos.add(ck); }
      const f = cell(ds, i, 'faultText') || cell(ds, i, 'faultCode'); if (f) { const fk = compact(f); faults.add(fk); allFaults.add(fk); }
    }
    totalRows += sheet.count;
    rows.push([sheet.file, sheet.name, sheet.count, sheet.columns.length, locos.size, faults.size]);
    rowIndexes.push(idx);
    rowLabels.push(`${sheet.file} / ${sheet.name}`);
  }
  const columns = [{ label: 'File' }, { label: 'Worksheet' }, { label: 'Rows', numeric: true }, { label: 'Columns', numeric: true }, { label: 'Distinct Locos', numeric: true }, { label: 'Distinct Faults', numeric: true }];
  const fileCount = new Set(sheets.map((s) => s.fileId)).size;
  return { mode: 'overall_summary', columns, rows, rowIndexes, totalRecords: totalRows, totalGroups: sheets.length, fileCount, allLocos: allLocos.size, allFaults: allFaults.size, groupBy: 'Worksheet', rowLabels };
}

/** Row ids of a stored aggregate in the requested order (default: as computed, i.e. by frequency). */
export function orderAggregate(set, sort = null, dir = 'asc') {
  const order = set.rows.map((_, rid) => rid);
  const col = Number.isInteger(sort) && sort >= 0 && sort < set.columns.length ? sort : null;
  if (col !== null) {
    const num = set.columns[col].numeric, s = dir === 'desc' ? -1 : 1;
    order.sort((a, b) => s * (num ? Number(set.rows[a][col]) - Number(set.rows[b][col]) : collator.compare(String(set.rows[a][col]), String(set.rows[b][col]))) || a - b);
  }
  return order;
}

/** Sorted / paged view of a stored aggregate. Rows keep a stable `rid` (position in the stored table) for drill-down. */
export function pageAggregate(set, { page = 1, pageSize = 50, sort = null, dir = 'asc' } = {}) {
  const order = orderAggregate(set, sort, dir);
  const total = order.length, size = Math.min(Math.max(Number(pageSize) || 50, 1), 500), pages = Math.max(1, Math.ceil(total / size)), p = Math.min(Math.max(Number(page) || 1, 1), pages);
  const slice = order.slice((p - 1) * size, p * size);
  return { page: p, pageSize: size, totalPages: pages, total, from: total ? (p - 1) * size + 1 : 0, to: Math.min(p * size, total), rows: slice.map((rid) => ({ rid, v: set.rows[rid], count: set.rowIndexes[rid].length })) };
}
