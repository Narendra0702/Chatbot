import { inferRequestedColumn } from './question.service.js';
import { generateGroundedAnswer } from './llm.service.js';
import { planQuery, executePlan, diagnose, distinctLocos, interpretation } from './query.service.js';
import { aggregate } from './aggregate.service.js';
import { compact } from './text.service.js';
import { evaluateLocoAst } from './boolean.service.js';

function locoKeyAt(ds, i) {
  const s = ds.sheetOf(i), idCol = s.roles.locoId;
  if (idCol === undefined) return '';
  const id = compact(ds.records[i][s.columns[idCol].key || s.columns[idCol].label]);
  if (!id) return '';
  const cls = s.roles.class !== undefined ? compact(ds.records[i][s.columns[s.roles.class].key || s.columns[s.roles.class].label]) : '';
  return `${id}|${cls}`;
}

const NOT_FOUND = 'I could not find this information in the uploaded Excel database.';
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function describeMisses(checks) {
  const parts = checks.map((c) => c.kind === 'unknown' ? `"${c.value}" does not appear in the selected data` : `${c.kind === 'entity' ? `${c.label} = ${c.value}` : `"${c.value}"`} matches ${plural(c.count, 'record')}`);
  return checks.length > 1 || checks.some((c) => c.kind === 'unknown') ? `Checked individually: ${parts.join('; ')}.` : '';
}

/**
 * Answer one question. Pipeline: plan (entities / filler / phrases / intent) -> execute -> either an aggregate table or a
 * complete raw-row result set. opts: { scope: {fileIds|sheetKeys}, context: {loco:{value,class}} }.
 */
export async function answerQuestion(store, question, history = [], resultSets = null, opts = {}) {
  const dataset = store.get();
  if (!dataset) return { answer: 'Upload an Excel workbook first.', records: [], total: 0, intent: 'search' };
  const plan = planQuery(dataset, question, { scope: opts.scope, context: opts.context });
  const column = inferRequestedColumn(question, dataset.columns), interpreted = interpretation(plan);
  const base = { requestedColumn: column, interpreted, scopeSheets: plan.sheets.length, totalSheets: dataset.sheets.length };
  const context = opts.context?.loco ? { loco: opts.context.loco } : { loco: null };

  if (!plan.sheets.length) return { ...base, answer: 'No files or worksheets are selected. Tick at least one file in the Data files panel.', records: [], total: 0, intent: 'search', context };
  if (plan.clarify) return { ...base, answer: 'Tell me what to look for, for example a locomotive number, a station, a fault wording or "fault frequency of loco 12345".', records: [], total: 0, intent: 'clarify', context };
  if (plan.unsupportedReason) return { ...base, answer: plan.unsupportedReason, records: [], total: 0, intent: 'clarify', context };
  if (plan.booleanError) return { ...base, answer: plan.booleanError, records: [], total: 0, intent: 'clarify', context };
  if (plan.contradictions?.length) return { ...base, answer: `Contradictory conditions: ${plan.contradictions.join(' ')}`, detail: plan.booleanText || undefined, records: [], total: 0, intent: plan.aggregate ? 'aggregate' : 'search', context };
  if (plan.needsLoco) return { ...base, answer: 'Which locomotive do you mean? Include its number, for example "fault frequency of loco 12345", or run a search for one locomotive first and then ask about "this locomotive".', records: [], total: 0, intent: 'aggregate', context };
  if (plan.needsTwoLocos) return { ...base, answer: 'Which two locomotives do you want to compare? Include both numbers, for example "Compare locomotive 12345 and 12346 based on total faults."', records: [], total: 0, intent: 'aggregate', context };
  if (plan.needsZone) return { ...base, answer: 'Which zone do you mean? Include a zone name, for example "Which faults have never occurred in NCR?".', records: [], total: 0, intent: 'aggregate', context };
  if (plan.needsDate) return { ...base, answer: 'Which date do you mean? Include a date, for example "Show the fault frequency before and after 2026-06-01" or "15/06/2026".', records: [], total: 0, intent: 'aggregate', context };

  const notFound = (extra = {}) => {
    const checks = diagnose(dataset, plan);
    const locoEnt = plan.entities.find((e) => e.isLoco);
    const conceptSeg = plan.segments.find((s) => s.concept);
    const zeroMsg = locoEnt && conceptSeg && checks.some((c) => c.kind === 'entity' && c.count > 0)
      ? `${locoEnt.label || 'Loco'} ${locoEnt.display} faced ${conceptSeg.raw} 0 times.`
      : NOT_FOUND;
    return { ...base, answer: zeroMsg, detail: describeMisses(checks), checks, records: [], total: 0, intent: plan.aggregate ? 'aggregate' : 'search', context, ...extra };
  };
  let excludeIndexes = null, includeLocos = null, excludeLocos = null, segCounts = null, allIndexes = null;
  let indexes;
  const isRoleMode = ['classes', 'zone', 'division', 'shed', 'location'].includes(plan.aggregate);
  if (['missing_columns', 'overall_summary'].includes(plan.aggregate)) {
    indexes = plan.sheets.flatMap((s) => Array.from({ length: s.count }, (_, k) => s.start + k));
  } else if (plan.aggregate === 'zone_anomalies' || (isRoleMode && (plan.includeZero || plan.excludeEntities?.length))) {
    indexes = executePlan(dataset, plan).indexes;
    allIndexes = executePlan(dataset, { ...plan, entities: [], segments: [], booleanAst: null, excludeEntities: [] }).indexes;
  } else if (plan.locoBooleanMode && plan.booleanAst) {
    const scopePlan = { ...plan, entities: [], segments: [], booleanAst: null };
    indexes = executePlan(dataset, scopePlan).indexes;
    const sheetRowMatches = (node) => {
      const m = new Map();
      for (const s of plan.sheets) {
        if (node.type === 'PHRASE') m.set(s.key, plan.matcher.rowsFor(s, node.segment));
        else if (node.type === 'ENTITY') {
          const mask = new Uint8Array(s.count);
          const cols = [...new Set(node.entity.matches.filter((x) => x.sheet === s).map((x) => x.col))];
          for (const col of cols) {
            const k = s.columns[col].key || s.columns[col].label;
            for (let i = 0; i < s.count; i++) if (compact(dataset.records[s.start + i][k]) === node.entity.key) mask[i] = 1;
          }
          m.set(s.key, mask);
        }
      }
      return m;
    };
    includeLocos = evaluateLocoAst(plan.booleanAst, dataset, indexes, { locoKeyAt, sheetRowMatches });
  } else if (plan.negateEntities) {
    indexes = executePlan(dataset, { ...plan, entities: [], booleanAst: null }).indexes;
    excludeIndexes = executePlan(dataset, { ...plan, booleanAst: null }).indexes;
  } else if (plan.negateSegments) {
    indexes = executePlan(dataset, { ...plan, segments: [], booleanAst: null }).indexes;
    const negRows = executePlan(dataset, { ...plan, booleanAst: null }).indexes;
    excludeLocos = new Set(negRows.map((i) => locoKeyAt(dataset, i)).filter(Boolean));
  } else if (plan.compoundLocoFilter) {
    indexes = executePlan(dataset, { ...plan, segments: [], booleanAst: null }).indexes;
    const segRows = executePlan(dataset, { ...plan, booleanAst: null }).indexes;
    segCounts = new Map();
    for (const i of segRows) { const k = locoKeyAt(dataset, i); if (k) segCounts.set(k, (segCounts.get(k) || 0) + 1); }
  } else if (plan.segmentLogic === 'loco_and' && plan.segments.length >= 2) {
    const allIdx = new Set();
    let common = null;
    for (let si = 0; si < plan.segments.length; si++) {
      const skip = plan.segments.map((_, k) => k).filter((k) => k !== si);
      const part = executePlan(dataset, plan, { skipSegments: skip }).indexes;
      const keys = new Set();
      for (const i of part) { allIdx.add(i); const k = locoKeyAt(dataset, i); if (k) keys.add(k); }
      common = common === null ? keys : new Set([...common].filter((k) => keys.has(k)));
    }
    includeLocos = common || new Set();
    indexes = [...allIdx];
  } else {
    indexes = executePlan(dataset, plan).indexes;
  }
  if (!indexes.length) return notFound();

  const locos = distinctLocos(dataset, indexes);
  const nextContext = locos.size === 1 ? { loco: [...locos.values()][0] } : { loco: null };
  const highlightTerms = [...plan.entities.map((e) => e.display), ...plan.segments.flatMap((s) => [s.raw, ...(s.concept ? s.concept.expand : [])])];

  // ---------------- aggregation
  if (plan.aggregate) {
    let agg;
    const excludeKeys = plan.excludeEntities?.length ? plan.excludeEntities.map((e) => e.key) : null;
    try { agg = aggregate(dataset, indexes, { mode: plan.aggregate, dir: plan.dir, limit: plan.limit, faultLimit: plan.faultLimit, countFilter: plan.countFilter, paretoPct: plan.paretoPct, excludeIndexes, sortByDistinct: plan.sortByDistinct, filterByDistinct: plan.filterByDistinct, wantsAvg: plan.wantsAvg, sortByCount: plan.sortByCount, windowDays: plan.windowDays ?? 7, splitDate: plan.splitDate, includeLocos, excludeLocos, segCounts, compoundLocoFilter: plan.compoundLocoFilter, sortByRole: plan.sortByRole, allIndexes, sheets: plan.sheets, excludeKeys, includeZero: plan.includeZero }); }
    catch (e) { if (e.code === 'NO_FAULT_COLUMN' || e.code === 'NO_DATE_COLUMN') return { ...base, answer: e.message, records: [], total: indexes.length, intent: 'aggregate', context }; throw e; }
    if (!agg.rows.length) {
      if (plan.aggregate === 'patterns') return { ...base, answer: 'No two locomotives in the selected data share an identical set of fault types.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'shared_faults') return { ...base, answer: 'No fault type occurred on more than one locomotive in the selected data.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'repeated_window') return { ...base, answer: `No locomotives reported repeated faults within ${plan.windowDays ?? 7} days.`, records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'consecutive_days') return { ...base, answer: 'No locomotives reported recurring faults on consecutive days.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'zone_mom') return { ...base, answer: agg.needsMoreMonths ? 'At least two months of dated records are required to compare against the previous month.' : 'No zone experienced an increase in faults compared with the previous month.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'mtbf') return { ...base, answer: 'No locomotive has at least two dated faults to compute an average time between faults.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'multi_zone_locos') return { ...base, answer: 'No locomotives reported faults in more than one railway zone.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'multi_loc_fault') return { ...base, answer: 'No locomotives had the same fault occurring at multiple locations.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'class_outliers') return { ...base, answer: 'No locomotives had unusually high fault counts compared with their class average.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'serious_faults') return { ...base, answer: 'No locomotives had multiple types of serious faults.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'duplicate_records') return { ...base, answer: 'No duplicate fault records were found in the uploaded files.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'conflicting_locos') return { ...base, answer: 'No conflicting records (multiple classes, sheds, or zones) were found for any locomotive.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.aggregate === 'missing_columns') return { ...base, answer: 'No columns contain missing or blank information.', records: [], total: 0, intent: 'aggregate', context };
      if (plan.countFilter || plan.negateEntities || plan.negateSegments || plan.compoundLocoFilter || plan.segmentLogic === 'loco_and') return { ...base, answer: plan.negateEntities ? 'Every recorded fault has occurred at least once in that selection.' : plan.aggregate === 'fleet' ? 'No locomotives matched those criteria.' : isRoleMode ? `No ${agg.groupBy || plan.aggregate} matched that fault count range.` : 'No fault types matched that occurrence count range.', records: [], total: 0, intent: 'aggregate', context };
      return notFound();
    }
    const filters = plan.entities.map((e) => `${plan.negateEntities ? 'NOT ' : ''}${e.label} = ${e.display}`).concat(plan.segments.map((s) => `"${s.raw}"`));
    const loco = plan.aggregate === 'single_loco' ? (() => { const l = [...locos.values()][0]; return l || { value: plan.entities.find((e) => e.isLoco)?.display, label: agg.groupBy, class: '' }; })() : null;
    const title = plan.aggregate === 'single_loco'
      ? `Fault frequency – ${loco.label || 'Loco'} ${loco.value}${loco.class ? ` (${loco.class})` : ''}`
      : plan.aggregate === 'fleet' ? (plan.compare ? 'Locomotive fault comparison' : 'Total faults per locomotive')
      : isRoleMode ? (plan.compare ? `${agg.groupBy} comparison` : `Fault frequency by ${agg.groupBy}`)
      : plan.aggregate === 'monthly' ? (plan.compare ? 'Monthly fault comparison' : 'Monthly fault trend')
      : plan.aggregate === 'repeated_window' ? `Repeated faults within ${plan.windowDays ?? 7} days`
      : plan.aggregate === 'zone_mom' ? `Zones with fault increase (${agg.prevMk} → ${agg.currMk})`
      : plan.aggregate === 'consecutive_days' ? 'Locomotives with recurring faults on consecutive days'
      : plan.aggregate === 'mtbf' ? 'Average time between faults per locomotive'
      : plan.aggregate === 'before_after' ? `Fault frequency before & after ${agg.splitStr}`
      : plan.aggregate === 'multi_zone_locos' ? 'Locomotives with faults in multiple zones'
      : plan.aggregate === 'multi_loc_fault' ? 'Locomotives with same fault at multiple locations'
      : plan.aggregate === 'class_outliers' ? 'Locomotives with unusually high faults vs class average'
      : plan.aggregate === 'zone_anomalies' ? `Fault pattern analysis${filters.length ? ` – ${filters.join(', ')}` : ''}`
      : plan.aggregate === 'serious_faults' ? 'Locomotives with multiple types of serious faults'
      : plan.aggregate === 'duplicate_records' ? 'Duplicate fault records'
      : plan.aggregate === 'conflicting_locos' ? 'Locomotives with conflicting records'
      : plan.aggregate === 'missing_columns' ? 'Columns with missing information'
      : plan.aggregate === 'overall_summary' ? 'Overall summary of uploaded Excel files'
      : plan.aggregate === 'shared_faults' ? 'Faults shared across locomotives'
      : plan.aggregate === 'patterns' ? 'Locomotives with identical fault patterns'
      : plan.paretoPct !== null ? `Top faults accounting for ${plan.paretoPct}% of failures`
      : plan.negateEntities ? 'Faults never occurring in selection'
      : 'Fault frequency';
    const groupWord = plan.aggregate === 'fleet' ? 'locomotive' : plan.aggregate === 'classes' ? 'class' : isRoleMode ? plan.aggregate : plan.aggregate === 'patterns' ? 'shared pattern' : 'distinct fault';
    const subtitle = `${plural(agg.totalRecords, 'fault record')} · ${plural(agg.totalGroups, groupWord)} · ${plan.dir === 'asc' ? 'ascending' : 'descending'} by count${plan.limit ? ` · top ${plan.limit}` : ''}${plan.faultLimit ? ` · top ${plan.faultLimit} faults/loco` : ''}${filters.length ? ` · ${filters.join(', ')}` : ''}`;
    const nIdx = agg.columns.findIndex((c) => c.numeric), top = agg.rows[0];
    let answer;
    if (plan.aggregate === 'single_loco') {
      const segLabel = plan.segments.map((s) => s.raw).join(' / ');
      answer = plan.explainTopLoco
        ? `${loco.label || 'Loco'} ${loco.value}${loco.class ? ` (${loco.class})` : ''} has ${plural(agg.totalRecords, 'fault record')} driven primarily by ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}% of its faults)${agg.rows[1] ? ` and ${agg.rows[1][0]} (${agg.rows[1][nIdx]}×, ${agg.rows[1][nIdx + 1]}%)` : ''}.`
        : segLabel
        ? `${loco.label || 'Loco'} ${loco.value}${loco.class ? ` (${loco.class})` : ''} faced ${segLabel} ${plural(agg.totalRecords, 'time')}. Most frequent: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`
        : `${loco.label || 'Loco'} ${loco.value}${loco.class ? ` (${loco.class})` : ''} has ${plural(agg.totalRecords, 'fault record')} across ${plural(agg.totalGroups, 'distinct fault')}. Most frequent: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`;
    } else if (isRoleMode) {
      const locosIdx = agg.columns.findIndex((c) => c.label === 'Locomotives');
      const totalIdx = agg.columns.findIndex((c) => c.label === 'Total Faults');
      const shareIdx = agg.columns.findIndex((c) => c.label === 'Share %');
      const avgIdx = agg.columns.findIndex((c) => c.label === 'Avg Faults / Loco');
      const distIdx = agg.columns.findIndex((c) => c.label === 'Distinct Fault Types');
      if (agg.rows.length >= 2) {
        const lines = agg.rows.slice(0, 10).map((r) => `• ${r[0]}: ${r[totalIdx]} faults (${r[shareIdx]}%) across ${plural(r[locosIdx], 'locomotive')} · avg ${r[avgIdx]}/loco${distIdx >= 0 ? ` · ${r[distIdx]} distinct fault types` : ''}`);
        const diff = Math.abs(Number(agg.rows[0][totalIdx]) - Number(agg.rows[1][totalIdx]));
        const lead = plan.wantsAvg
          ? `Average faults per locomotive by ${agg.groupBy} (highest: ${agg.rows[0][0]} at ${agg.rows[0][avgIdx]} faults/loco)`
          : plan.sortByDistinct
          ? `${agg.rows[0][0]} has the widest variety of fault types (${agg.rows[0][distIdx]} distinct types)`
          : `${agg.rows[0][0]} has the highest fault frequency with ${agg.rows[0][totalIdx]} faults (${agg.rows[0][shareIdx]}%)${plan.compare ? ` — difference between top two: ${diff} faults` : ''}`;
        answer = `${lead}.\n\n${lines.join('\n')}`;
      } else {
        answer = `${top[0]} has ${top[totalIdx]} faults (${top[shareIdx]}%) across ${plural(top[locosIdx], 'locomotive')} (avg ${top[avgIdx]}/loco).`;
      }
    } else if (plan.aggregate === 'monthly') {
      const totalIdx = agg.columns.findIndex((c) => c.label === 'Total Faults');
      const shareIdx = agg.columns.findIndex((c) => c.label === 'Share %');
      const lines = agg.rows.map((r) => `• ${r[0]}: ${r[totalIdx]} faults (${r[shareIdx]}%)`);
      if (plan.compare && agg.rows.length >= 2) {
        const diff = Math.abs(Number(agg.rows[0][totalIdx]) - Number(agg.rows[1][totalIdx]));
        answer = `Monthly fault comparison (difference: ${diff} faults):\n\n${lines.join('\n')}`;
      } else if (plan.sortByCount) {
        answer = `${agg.rows[0][0]} had the highest number of faults with ${agg.rows[0][totalIdx]} faults (${agg.rows[0][shareIdx]}%).\n\n${lines.join('\n')}`;
      } else {
        answer = `${plural(agg.totalRecords, 'fault record')} across ${plural(agg.totalGroups, 'month')}:\n\n${lines.join('\n')}`;
      }
    } else if (plan.aggregate === 'repeated_window') {
      const faultIdx = agg.columns.findIndex((c) => c.label === 'Repeated Fault');
      const occIdx = agg.columns.findIndex((c) => c.label.startsWith('Occurrences'));
      answer = `Found ${plural(agg.totalGroups, 'locomotive-fault pair')} with repeated faults within ${plan.windowDays ?? 7} days. Top: Loco ${top[0]} — ${top[faultIdx]} (${top[occIdx]} occurrences).`;
    } else if (plan.aggregate === 'zone_mom') {
      const prevIdx = 1, currIdx = 2, incIdx = 3, pctIdx = 4;
      const lines = agg.rows.map((r) => `• ${r[0]}: ${r[prevIdx]} → ${r[currIdx]} (+${r[incIdx]}, +${r[pctIdx]}%)`);
      answer = `${plural(agg.totalGroups, 'zone')} experienced an increase in faults from ${agg.prevMk} to ${agg.currMk}:\n\n${lines.join('\n')}`;
    } else if (plan.aggregate === 'consecutive_days') {
      const faultIdx = agg.columns.findIndex((c) => c.label === 'Recurring Fault');
      const pairsIdx = agg.columns.findIndex((c) => c.label === 'Consecutive Day Pairs');
      answer = `Found ${plural(agg.totalGroups, 'locomotive-fault pair')} recurring on consecutive days. Top: Loco ${top[0]} — ${top[faultIdx]} (${top[pairsIdx]} consecutive day pairs).`;
    } else if (plan.aggregate === 'mtbf') {
      const daysIdx = agg.columns.findIndex((c) => c.label === 'Avg Gap (Days)');
      const hrsIdx = agg.columns.findIndex((c) => c.label === 'Avg Gap (Hours)');
      if (agg.rows.length === 1) {
        answer = `Loco ${top[0]} has an average time between faults of ${top[daysIdx]} days (${top[hrsIdx]} hours) across ${top[daysIdx - 1]} faults.`;
      } else {
        const fleetAvgDays = Math.round((agg.rows.reduce((s, r) => s + Number(r[daysIdx]), 0) / agg.rows.length) * 100) / 100;
        answer = `Average time between faults across ${plural(agg.totalGroups, 'locomotive')}: ${fleetAvgDays} days overall. Longest/shortest in table below.`;
      }
    } else if (plan.aggregate === 'before_after') {
      const totalIdx = agg.columns.findIndex((c) => c.label === 'Total Faults');
      const shareIdx = agg.columns.findIndex((c) => c.label === 'Share %');
      const r0 = agg.rows[0], r1 = agg.rows[1];
      answer = `Before ${agg.splitStr}: ${r0[totalIdx]} faults (${r0[shareIdx]}%). On / After ${agg.splitStr}: ${r1[totalIdx]} faults (${r1[shareIdx]}%).`;
    } else if (plan.aggregate === 'multi_zone_locos') {
      const zcIdx = agg.columns.findIndex((c) => c.label === 'Zones Count');
      const zIdx = agg.columns.findIndex((c) => c.label === 'Zones');
      answer = `Found ${plural(agg.totalGroups, 'locomotive')} with faults in more than one railway zone. Top: Loco ${top[0]} across ${top[zcIdx]} zones (${top[zIdx]}).`;
    } else if (plan.aggregate === 'multi_loc_fault') {
      const fIdx = agg.columns.findIndex((c) => c.label === 'Fault');
      const lcIdx = agg.columns.findIndex((c) => c.label === 'Locations Count');
      const lIdx = agg.columns.findIndex((c) => c.label === 'Locations');
      answer = `Found ${plural(agg.totalGroups, 'locomotive-fault pair')} occurring at multiple locations. Top: Loco ${top[0]} — ${top[fIdx]} at ${top[lcIdx]} locations (${top[lIdx]}).`;
    } else if (plan.aggregate === 'class_outliers') {
      answer = `Identified ${plural(agg.totalGroups, 'locomotive')} with unusually high fault counts compared with their class average. Highest: Loco ${top[0]} (${top[1]}) with ${top[2]} faults (${top[4]}× its class avg of ${top[3]}).`;
    } else if (plan.aggregate === 'zone_anomalies') {
      answer = `${agg.unusualCount ? `Detected ${plural(agg.unusualCount, 'elevated/unusual fault pattern')}` : 'Fault pattern breakdown'}${filters.length ? ` in ${filters.join(', ')}` : ''}. Highest spike: ${top[0]} (${top[2]}% zone share vs ${top[3]}% fleet share, ${top[4]}×).`;
    } else if (plan.aggregate === 'serious_faults') {
      answer = `Found ${plural(agg.totalGroups, 'locomotive')} with multiple types of serious faults. Top: Loco ${top[0]} (${top[1]}) with ${top[2]} serious fault types (${top[4]}).`;
    } else if (plan.aggregate === 'duplicate_records') {
      answer = `Found ${plural(agg.totalGroups, 'duplicate record group')} (${plural(agg.totalRecords, 'total rows')}). Most repeated: Loco ${top[0]} — ${top[1]} (${top[4]}×).`;
    } else if (plan.aggregate === 'conflicting_locos') {
      answer = `Found ${plural(agg.totalGroups, 'locomotive')} with conflicting attribute records. Top: Loco ${top[0]} (${top[1]}: ${top[2]}).`;
    } else if (plan.aggregate === 'missing_columns') {
      answer = `Found ${plural(agg.totalGroups, 'column')} with missing values (${plural(agg.totalRecords, 'blank cells')} total). Most missing: "${top[0]}" in ${top[1]} (${top[2]} of ${top[3]} rows, ${top[4]}%).`;
    } else if (plan.aggregate === 'overall_summary') {
      answer = `Uploaded database summary: ${plural(agg.fileCount, 'file')}, ${plural(agg.totalGroups, 'worksheet')}, ${plural(agg.totalRecords, 'record')} across ${plural(agg.allLocos, 'distinct locomotive')} and ${plural(agg.allFaults, 'distinct fault type')}.`;
    } else if (plan.aggregate === 'shared_faults') {
      const locosIdx = agg.columns.findIndex((c) => c.label === 'Locomotives');
      const occIdx = agg.columns.findIndex((c) => c.label === 'Occurrences');
      answer = `Found ${plural(agg.totalGroups, 'fault type')} experienced by multiple locomotives (${plural(agg.totalRecords, 'record')} total). Most widespread: ${top[0]} across ${plural(top[locosIdx], 'locomotive')} (${top[occIdx]} occurrences).`;
    } else if (plan.aggregate === 'patterns') {
      const locosIdx = agg.columns.findIndex((c) => c.label === 'Locomotives');
      const affIdx = agg.columns.findIndex((c) => c.label === 'Affected Locomotives');
      answer = `Found ${plural(agg.totalGroups, 'identical fault pattern')} shared by multiple locomotives. Largest group (${top[locosIdx]} locomotives): ${top[affIdx]} — [${top[0]}].`;
    } else if (plan.aggregate === 'fleet' && plan.compare && agg.rows.length >= 2) {
      const totalIdx = agg.columns.findIndex((c) => c.label === 'Total Faults');
      const clsIdx = agg.columns.findIndex((c) => c.role === 'class');
      const a = agg.rows[0], b = agg.rows[1];
      const diff = Math.abs(Number(a[totalIdx]) - Number(b[totalIdx]));
      const aCls = clsIdx >= 0 && a[clsIdx] ? ` (${a[clsIdx]})` : '';
      const bCls = clsIdx >= 0 && b[clsIdx] ? ` (${b[clsIdx]})` : '';
      answer = diff === 0
        ? `Loco ${a[0]}${aCls} and Loco ${b[0]}${bCls} have the same total faults (${a[totalIdx]} each; difference: 0).`
        : `Loco ${a[0]}${aCls} has more faults than Loco ${b[0]}${bCls}: ${a[totalIdx]} vs ${b[totalIdx]} (difference: ${diff} fault${diff === 1 ? '' : 's'}).`;
    } else if (plan.aggregate === 'fleet') {
      const clsIdx = agg.columns.findIndex((c) => c.role === 'class');
      const totalIdx = agg.columns.findIndex((c) => c.label === 'Total Faults');
      const distinctIdx = agg.columns.findIndex((c) => c.label === 'Distinct Fault Types');
      const faultsIdx = agg.columns.findIndex((c) => c.label === 'Faults');
      const maxShown = 5;
      const shown = agg.rows.slice(0, maxShown).map((r) => {
        const cls = clsIdx >= 0 && r[clsIdx] ? ` (${r[clsIdx]})` : '';
        const distNote = distinctIdx >= 0 ? ` (${r[distinctIdx]} distinct types)` : '';
        let faultsSummary = '';
        if (faultsIdx >= 0 && r[faultsIdx]) {
          const items = String(r[faultsIdx]).split(/,\s*(?=[^,()]*\(\d+\))/).filter(Boolean);
          const preview = items.slice(0, 2).join(', ');
          faultsSummary = ` — ${preview}${items.length > 2 ? ` (+${items.length - 2} more)` : ''}`;
        }
        return `• Loco ${r[0]}${cls}: total faults ${r[totalIdx]}${distNote}${faultsSummary}`;
      });
      const more = agg.rows.length > maxShown ? `\n\nShowing top ${maxShown} of ${agg.rows.length} locomotives. Click "More" in the Faults column for the complete fault list, or click any row for raw records.` : '';
      const skippedNote = agg.skipped ? ` (${plural(agg.skipped, 'record')} had no locomotive number and were left out.)` : '';
      if (plan.explainTopLoco && agg.rows.length) {
        const cls = clsIdx >= 0 && top[clsIdx] ? ` (${top[clsIdx]})` : '';
        const topFaultIdx = agg.columns.findIndex((c) => c.label === 'Top Recurring Fault');
        const topCntIdx = agg.columns.findIndex((c) => c.label === 'Top Fault Count');
        const reason = topFaultIdx >= 0 && top[topFaultIdx] ? ` — driven primarily by ${top[topFaultIdx]} (${top[topCntIdx]}×)` : '';
        answer = `Loco ${top[0]}${cls} has the highest fault frequency with ${top[totalIdx]} faults${reason}.\n\n${shown.join('\n')}${more}`;
      } else {
        answer = `${plural(agg.totalGroups, 'locomotive')} with ${plural(agg.totalRecords, 'fault record')} in total${filters.length ? ` (${filters.join(', ')})` : ''}${skippedNote}:\n\n${shown.join('\n')}${more}`;
      }
    } else if (plan.percentOfTotal) {
      const scopeTotal = executePlan(dataset, { ...plan, segments: [] }).indexes.length || plan.sheets.reduce((s, sh) => s + sh.count, 0);
      const share = scopeTotal ? Math.round((indexes.length / scopeTotal) * 1000) / 10 : 0;
      const label = plan.segments.map((s) => s.raw).join(' / ') || 'Matching faults';
      answer = `${label} account for ${share}% of total faults (${indexes.length.toLocaleString('en-US')} of ${scopeTotal.toLocaleString('en-US')} fault records across ${plural(agg.totalGroups, 'distinct fault')}).`;
    } else if (plan.distinctCount) {
      answer = `There are ${plural(agg.totalGroups, 'distinct fault type')} recorded across ${plural(agg.totalRecords, 'fault record')}. Most frequent: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`;
    } else if (plan.paretoPct !== null) {
      answer = `${plural(agg.totalGroups, 'fault type')} account for ${agg.cumulativePct}% (target ${plan.paretoPct}%) of all ${plural(agg.allRecords, 'recorded fault')}. Top fault: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`;
    } else if (plan.negateEntities) {
      answer = `Found ${plural(agg.totalGroups, 'fault type')} that never occurred in ${plan.entities.map((e) => `${e.label} ${e.display}`).join(', ')} (${plural(agg.totalRecords, 'occurrence')} elsewhere).`;
    } else if (plan.countFilter) {
      answer = `Found ${plural(agg.totalGroups, 'fault type')} matching the occurrence filter (${plural(agg.totalRecords, 'record')} total). Top match: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`;
    } else {
      answer = `${plural(agg.totalRecords, 'fault record')} fall into ${plural(agg.totalGroups, 'distinct fault')}. Most frequent: ${top[0]} (${top[nIdx]}×, ${top[nIdx + 1]}%).`;
    }
    const set = resultSets ? resultSets.createAggregate({ query: question, title, subtitle, agg, loco, highlightTerms }) : null;
    return {
      ...base, answer, records: [], total: agg.totalRecords, intent: 'aggregate', context: plan.aggregate === 'single_loco' && loco ? { loco } : nextContext,
      aggregate: { id: set?.id, mode: agg.mode, title, subtitle, groupBy: agg.groupBy, totalGroups: agg.totalGroups, totalRecords: agg.totalRecords, columns: agg.columns, loco, ...(set ? {} : { rows: agg.rows }) }
    };
  }

  // ---------------- plain search (complete result set kept server-side for the grid)
  const resultSet = resultSets ? resultSets.create({ query: question, indexes, highlightTerms }) : null;
  const excerpt = indexes.slice(0, 8).map((i) => dataset.records[i]);
  const requested = column && plan.entities.length ? excerpt.map((r) => ({ ...r, _requestedValue: r[column] })) : excerpt;
  const only = plan.entities.length === 1 && !plan.segments.length ? plan.entities[0] : null;
  let answer = `${indexes.length === 1 ? 'Found one matching record' : `Found ${indexes.length.toLocaleString('en-US')} matching records`}${only ? ` for ${only.label} ${only.display}` : ''}${locos.size > 1 ? ` across ${plural(locos.size, 'locomotive')}` : ''}.`;
  if (locos.size >= 1 && (plan.segments.length > 0 || plan.entities.some((e) => e.role === 'location' || e.role === 'faultCode'))) {
    const maxLocos = 8;
    const locoList = [...locos.values()].slice(0, maxLocos).map((l) => `${l.value}${l.class ? ` (${l.class})` : ''}`).join(', ');
    answer += `\n\nAffected locomotives: ${locoList}${locos.size > maxLocos ? `, and ${locos.size - maxLocos} more` : ''}.`;
  }
  if (column && only && indexes.length === 1) { const v = excerpt[0][column]; answer += ` ${column}: ${v === '' || v == null ? 'This field is blank in the workbook.' : v}`; }
  const contextualHistory = Array.isArray(history) ? history.slice(-4).map((x) => String(x?.content || '').slice(0, 500)).join('\n') : '';
  answer = await generateGroundedAnswer({ question, history: contextualHistory, records: requested, fallback: answer });
  return { ...base, answer, records: requested, total: indexes.length, intent: plan.entities.length === 1 && indexes.length < 500 ? 'record' : 'search', context: nextContext, hasMore: indexes.length > excerpt.length, ...(resultSet ? { resultSetId: resultSet.id, highlightTerms: resultSet.highlightTerms } : {}) };
}
export { NOT_FOUND };
