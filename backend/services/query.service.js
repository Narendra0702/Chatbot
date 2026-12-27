import { norm, compact, words, stem, stemHay, phraseNeedle } from './text.service.js';
import { FILLER, FAULT_CONCEPTS } from '../config/semantics.config.js';
import { roleByIndex } from './schema.service.js';
import { extractDateFromQuestion, monthIndexOf, parseCellDate, dayIndex } from './date.service.js';
import { buildBooleanAst, detectContradictions, evaluateRowMask, formatAst } from './boolean.service.js';

/**
 * Query understanding, in four steps:
 *
 *  1. ENTITIES   Word n-grams of the question (longest first) are looked up against the WHOLE-CELL values of the
 *                uploaded data. "Kanpur Central" equals a Location cell "Kanpur Central" and nothing else; it can never
 *                match "Chennai Central". WAP-7 / WAP7 / wap 7 are the same key. Each entity becomes a filter on the
 *                column(s) it was found in (field-aware). Different columns are AND-ed, one column is OR-ed.
 *  2. FILLER     Conversational words (give me, who face, issue, locomotives ...) are stripped.
 *  3. PHRASES    What is left is split into phrases that really occur in the data (longest first). A phrase matches
 *                only as adjacent whole words (stemmed: braking = brake). Known fault concepts (emergency braking) also
 *                search their usual wordings in the fault columns. Phrases are AND-ed, never OR-ed.
 *  4. INTENT     Frequency / per-locomotive wording selects an aggregation instead of a plain search.
 *
 * Nothing is keyed on a fixed header name; columns are found through the roles in schema.service.js and through the
 * values themselves.
 */
const MAX_NGRAM = 6;
const hintPatterns = [
  ['locoId', /(\b(loco|locomotive|engine)\s*)?\b(no|number|num|nos|id)$/], ['class', /\b(class|type|model)$/], ['location', /\b(location|station|at|near|in)$/],
  ['shed', /\bshed$/], ['zone', /\bzone$/], ['division', /\bdivision$/], ['faultCode', /\bcode$/]
];

// ------------------------------------------------------------------ scope + per-sheet caches
export function sheetsInScope(ds, scope) {
  const keys = Array.isArray(scope?.sheetKeys) ? new Set(scope.sheetKeys.map(String)) : null;
  const fileIds = Array.isArray(scope?.fileIds) ? new Set(scope.fileIds.map(String)) : null;
  return ds.sheets.filter((s) => (keys ? keys.has(s.key) : fileIds ? fileIds.has(s.fileId) : true));
}
const rawAt = (ds, sheet, col, i) => ds.records[sheet.start + i][sheet.columns[col].key || sheet.columns[col].label];
function colCache(map, ds, sheet, col, fn) {
  let arr = map.get(col);
  if (!arr) { arr = new Array(sheet.count); for (let i = 0; i < sheet.count; i++) arr[i] = fn(rawAt(ds, sheet, col, i)); map.set(col, arr); }
  return arr;
}
const keysOf = (ds, sheet, col) => colCache(sheet._c.keys, ds, sheet, col, (v) => compact(v));
const stemsOf = (ds, sheet, col) => colCache(sheet._c.stems, ds, sheet, col, (v) => stemHay(v));

/** Whole-cell value vocabulary: compact key -> [{sheet, col, count}]. Built once per dataset revision. */
function vocabulary(ds) {
  if (ds._vocab) return ds._vocab;
  const vocab = new Map();
  for (const sheet of ds.sheets) {
    const longText = sheet.roles.faultText;
    for (let col = 0; col < sheet.columns.length; col++) {
      if (col === longText) continue;
      let total = 0, n = 0;
      for (let i = 0; i < Math.min(sheet.count, 200); i++) { const v = String(rawAt(ds, sheet, col, i) ?? ''); if (v) { total += v.length; n++; } }
      if (n && total / n > 60) continue;                       // free text, not an entity column
      const counts = new Map();
      for (const k of keysOf(ds, sheet, col)) if (k && k.length <= 60) counts.set(k, (counts.get(k) || 0) + 1);
      for (const [k, count] of counts) { let list = vocab.get(k); if (!list) vocab.set(k, (list = [])); list.push({ sheet, col, count }); }
    }
  }
  return (ds._vocab = vocab);
}

function displayOf(ds, sheet, col, key) {
  const keys = keysOf(ds, sheet, col);
  for (let i = 0; i < keys.length; i++) if (keys[i] === key) return String(rawAt(ds, sheet, col, i)).trim();
  return key;
}

// ------------------------------------------------------------------ intent words
const RE_FREQ = /\b(frequency|frequencies|how (often|many times)|occurrences?|breakdown|distribution|(number|count|total) of (the )?(faults?|failures?|defects?|issues?|records?)|(how many|total|count of) (faults?|failures?|defects?|records?)|(most|least)\s+(common|frequent|frequently|recurring|repeated)|repeated\s+(faults?|failures?|defects?|issues?)|occur\s+(least|most)\s+frequently|(highest|largest|biggest|maximum|minimum|most|least|fewest|lowest)\s+(percentage|percent|share|number|faults?|records?|incidents?|variety)|what\s+(percentage|percent|share)|percentage\s+of\s+(total|all|recorded)|how many\s+(different|distinct|unique)\s+(types?\s+of\s+)?(faults?|failures?|defects?|issues?)|account(?:s|ing)?\s+for\s+\d{1,3}\s*%|\baverage\b|\bavg\b)\b/;
const RE_PER_LOCO = /\b(per|by|for each|each|every|wise)\s+(loco(motive)?s?|engines?)\b|\b(loco(motive)?|engine)[\s-]?wise\b|\b(which|what)\s+(loco(motive)?s?|engines?)\b.*\b(most|highest|top|worst|more)\b|\b(most|highest|worst)\b.*\b(faulty|faults?)\b.*\b(loco(motive)?s?|engines?)\b|\btop\s*\d*\s*(loco(motive)?s?|engines?)\b/;
const RE_SUPERLATIVE = /\b(most|highest|max|maximum|worst|least|fewest|lowest|minimum)\b/;
const RE_LOCO_WORD = /\b(loco(motive)?s?|engines?)\b/;
const RE_FAULT_WORD = /\b(faults?|faulty|failures?|defects?|issues?|problems?|incidents?)\b/;
const RE_ASC = /\b(ascending|fewest|least|lowest|minimum)\b/;
const RE_DEICTIC = /\b(this|that|same|above|selected|current)\s+(loco(motive)?|engine)\b|\b(this|that) one\b/;
const RE_ALL = /\b(all|every|everything)\b/;

// ------------------------------------------------------------------ planning
export function planQuery(ds, question, { scope = null, context = null } = {}) {
  const sheets = sheetsInScope(ds, scope), inScope = new Set(sheets);
  const original = String(question || ''), low = norm(original);

  // quoted phrases are kept verbatim (no filler stripping inside); preserve parentheses as explicit Boolean markers
  const quoted = []; let rest = original.replace(/["“]([^"”]{2,})["”]/g, (_, q) => { quoted.push(q.trim()); return ' '; });
  rest = rest.replace(/\(/g, ' __LPAREN__ ').replace(/\)/g, ' __RPAREN__ ');
  const tokens = words(rest), consumed = new Array(tokens.length).fill(false), stop = tokens.map((t) => FILLER.has(t));
  const plan = { question: original, sheets, entities: [], segments: [], unknown: [], ignored: [], limit: null, faultLimit: null, countFilter: null, paretoPct: null, percentOfTotal: false, distinctCount: false, negateEntities: false, negateSegments: false, needsZone: false, compare: false, needsTwoLocos: false, sortByDistinct: false, filterByDistinct: false, wantsAvg: false, segmentLogic: 'and', compoundLocoFilter: null, sortByRole: null, explainTopLoco: false, investigateFirst: false, months: null, lastDays: null, windowDays: null, splitDate: null, needsDate: false, sortByCount: false, dir: 'desc', aggregate: null, needsLoco: false, listAll: false, clarify: false, contextLoco: false, booleanAst: null, booleanText: '', booleanError: null, contradictions: [], excludeEntities: [], includeZero: false, unsupportedReason: null, locoBooleanMode: false };

  // "top 10", "which 10 faults", "bottom 10", "least 10"
  let limitIsFaultScope = false;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (/^(top|bottom|first|last|least|lowest|highest|which)$/.test(tokens[i]) && /^\d{1,3}$/.test(tokens[i + 1])) {
      plan.limit = Number(tokens[i + 1]);
      if (tokens[i] === 'which') { /* keep 'which' as stop */ } else consumed[i] = true;
      consumed[i + 1] = true;
      const after = tokens.slice(i + 2, i + 5).join(' ');
      if (/\b(recurring|common|faults?|failures?|defects?)\b/.test(after) && !/\b(locos?|locomotives?|engines?)\b/.test(tokens.slice(i + 2, i + 4).join(' '))) {
        limitIsFaultScope = true;
      }
      break;
    }
  }
  plan.dir = RE_ASC.test(low) ? 'asc' : 'desc';

  // count filters: "more than 5 times", "less than 20 times", "only once", "between 5 and 20", "at least 5"
  const markRange = (s, e) => { for (let k = s; k <= e && k < tokens.length; k++) consumed[k] = true; };
  const cf = { min: null, max: null };
  for (let i = 0; i < tokens.length; i++) {
    const t0 = tokens[i], t1 = tokens[i + 1], t2 = tokens[i + 2], t3 = tokens[i + 3];
    if (t0 === 'only' && t1 === 'once') { cf.min = 1; cf.max = 1; markRange(i, i + 1); }
    else if (t0 === 'once') { cf.min = 1; cf.max = 1; markRange(i, i); }
    else if ((t0 === 'more' || t0 === 'greater') && t1 === 'than' && /^\d+$/.test(t2)) {
      cf.min = Math.max(cf.min ?? -Infinity, Number(t2) + 1); markRange(i, t3 === 'times' || t3 === 'time' ? i + 3 : i + 2);
    } else if ((t0 === 'over' || t0 === 'above') && /^\d+$/.test(t1)) {
      cf.min = Math.max(cf.min ?? -Infinity, Number(t1) + 1); markRange(i, t2 === 'times' || t2 === 'time' ? i + 2 : i + 1);
    } else if (t0 === 'at' && t1 === 'least' && /^\d+$/.test(t2)) {
      cf.min = Math.max(cf.min ?? -Infinity, Number(t2)); markRange(i, t3 === 'times' || t3 === 'time' ? i + 3 : i + 2);
    } else if ((t0 === 'less' || t0 === 'fewer') && t1 === 'than' && /^\d+$/.test(t2)) {
      cf.max = Math.min(cf.max ?? Infinity, Number(t2) - 1); markRange(i, t3 === 'times' || t3 === 'time' ? i + 3 : i + 2);
    } else if ((t0 === 'under' || t0 === 'below') && /^\d+$/.test(t1)) {
      cf.max = Math.min(cf.max ?? Infinity, Number(t1) - 1); markRange(i, t2 === 'times' || t2 === 'time' ? i + 2 : i + 1);
    } else if (t0 === 'at' && t1 === 'most' && /^\d+$/.test(t2)) {
      cf.max = Math.min(cf.max ?? Infinity, Number(t2)); markRange(i, t3 === 'times' || t3 === 'time' ? i + 3 : i + 2);
    } else if (t0 === 'between' && /^\d+$/.test(t1) && t2 === 'and' && /^\d+$/.test(t3)) {
      cf.min = Number(t1); cf.max = Number(t3); markRange(i, tokens[i + 4] === 'times' ? i + 4 : i + 3);
    } else if (t0 === 'exactly' && /^\d+$/.test(t1)) {
      cf.min = Number(t1); cf.max = Number(t1); markRange(i, t2 === 'times' || t2 === 'time' ? i + 2 : i + 1);
    }
  }
  if (cf.min !== null || cf.max !== null) plan.countFilter = cf;

  // Time windows & months: "last 30 days", "within 7 days", "January and February", explicit dates
  for (let i = 0; i < tokens.length; i++) {
    const t0 = tokens[i], t1 = tokens[i + 1], t2 = tokens[i + 2];
    if ((t0 === 'last' || t0 === 'past') && /^\d{1,4}$/.test(t1) && /^days?$/.test(t2 || '')) {
      plan.lastDays = Number(t1); markRange(i, i + 2);
    } else if (t0 === 'within' && /^\d{1,4}$/.test(t1) && /^days?$/.test(t2 || '')) {
      plan.windowDays = Number(t1); markRange(i, i + 2);
    } else {
      const mi = monthIndexOf(t0);
      if (mi !== null) {
        if (!plan.months) plan.months = [];
        if (!plan.months.includes(mi)) plan.months.push(mi);
        consumed[i] = true;
      }
    }
  }
  const parsedSplit = extractDateFromQuestion(original);
  if (parsedSplit) {
    plan.splitDate = parsedSplit;
    const yStr = String(parsedSplit.getUTCFullYear()), mStr = String(parsedSplit.getUTCMonth() + 1), dStr = String(parsedSplit.getUTCDate());
    const mPad = mStr.padStart(2, '0'), dPad = dStr.padStart(2, '0');
    for (let i = 0; i < tokens.length; i++) {
      if ([yStr, mStr, dStr, mPad, dPad].includes(tokens[i])) consumed[i] = true;
    }
  }

  // Pareto percentage target: "80% of all recorded failures"
  const paretoMatch = original.match(/\baccount(?:s|ing)?\s+for\s+(\d{1,3})\s*%|\b(\d{1,3})\s*%\s+of\s+(?:all\s+)?(?:recorded\s+)?(?:faults?|failures?|defects?)\b/i);
  if (paretoMatch) {
    const pctVal = Number(paretoMatch[1] || paretoMatch[2]);
    if (pctVal > 0 && pctVal <= 100) {
      plan.paretoPct = pctVal;
      const idx = tokens.indexOf(String(pctVal));
      if (idx >= 0) consumed[idx] = true;
    }
  }
  // Treat generic "failure/failures" as filler when not paired with a known fault concept word (e.g. "recorded failures")
  for (let i = 0; i < tokens.length; i++) {
    if ((tokens[i] === 'failure' || tokens[i] === 'failures') && !/\b(brake|braking|comm|communication|compressor|power|earth)\b/.test(tokens[i - 1] || '')) {
      stop[i] = true;
    }
  }

  // Unsupported metadata guard (e.g. "home zone")
  if (/\bhome\s+(zone|shed|station|depot|division)\b/.test(low)) {
    const hasHomeCol = sheets.some((s) => s.columns.some((c) => /\bhome\b/i.test(c.label)));
    if (!hasHomeCol) plan.unsupportedReason = 'The uploaded sheets do not contain a "home zone" (or home shed/station) column, so faults cannot be checked against an assigned home zone.';
  }

  // Zero count wording: "had zero emergency braking faults"
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === 'zero' && /\b(faults?|failures?|defects?|issues?|incidents?|occurrences?)\b/.test(tokens.slice(i + 1, i + 5).join(' '))) {
      plan.countFilter = { min: 0, max: 0 };
      plan.includeZero = true;
      consumed[i] = true;
    }
  }
  if (plan.countFilter && plan.countFilter.min === null && plan.countFilter.max !== null && plan.countFilter.max >= 0) {
    plan.includeZero = true;
  }

  // Boolean operator markers on token positions (non-destructive; entity/phrase spans take priority over words inside them)
  const boolAt = new Array(tokens.length).fill(null);
  for (let i = 0; i < tokens.length; i++) {
    if (consumed[i]) continue;
    const t0 = tokens[i], t1 = tokens[i + 1];
    if (t0 === '__lparen__') { boolAt[i] = 'LPAREN'; consumed[i] = true; }
    else if (t0 === '__rparen__') { boolAt[i] = 'RPAREN'; consumed[i] = true; }
    else if (t0 === 'and' || t0 === 'but') {
      if (t0 === 'but' && t1 === 'include') {
        boolAt[i] = 'INCLUDE_IF';
        consumed[i] = consumed[i + 1] = true;
        let k = i + 2;
        while (k < tokens.length && /^(it|them|if|they|happened|occurred|is|was|in|at)$/.test(tokens[k])) { consumed[k] = true; k++; }
      } else {
        boolAt[i] = 'AND';
      }
    } else if (t0 === 'or') { boolAt[i] = 'OR'; }
    else if (t0 === 'not' || t0 === 'no' || t0 === 'without' || t0 === 'never') {
      const isFaultParticiple = t0 === 'not' && /^(raising|released|release|working|responding|charging|starting|opening|closing|glowing)$/.test(t1 || '');
      const isLocoNo = t0 === 'no' && /\b(loco|locos|locomotive|locomotives|engine|fault)\b/.test(tokens[i - 1] || '');
      if (!isFaultParticiple && !isLocoNo) {
        boolAt[i] = 'NOT';
      }
    } else if (t0 === 'except' || t0 === 'excluding' || t0 === 'exclude') { boolAt[i] = 'EXCEPT'; }
    else if (t0 === 'other' && t1 === 'than') { boolAt[i] = 'EXCEPT'; consumed[i] = consumed[i + 1] = true; }
    else if (t0 === 'only') { boolAt[i] = 'ONLY'; }
    else if (t0 === 'neither') { boolAt[i] = 'NEITHER'; }
    else if (t0 === 'nor') { boolAt[i] = 'NOR'; }
    else if (t0 === 'either') { boolAt[i] = 'EITHER'; }
    else if (t0 === 'include' && /^(it|them|if)$/.test(t1 || '')) {
      boolAt[i] = 'INCLUDE_IF';
      consumed[i] = true;
      let k = i + 1;
      while (k < tokens.length && /^(it|them|if|they|happened|occurred|is|was|in|at)$/.test(tokens[k])) { consumed[k] = true; k++; }
    }
  }

  // 1. entities
  const vocab = vocabulary(ds);
  const entitySpans = [];
  for (let n = Math.min(MAX_NGRAM, tokens.length); n >= 1; n--) {
    for (let s = 0; s + n <= tokens.length; s++) {
      if (consumed.slice(s, s + n).some(Boolean)) continue;
      const slice = tokens.slice(s, s + n);
      if (stop[s] || stop[s + n - 1]) continue;
      if (n === 1 && (slice[0].length < 2 || (/^\d+$/.test(slice[0]) && slice[0].length < 3))) continue;
      const key = slice.join('');
      let matches = (vocab.get(key) || []).filter((m) => inScope.has(m.sheet));
      if (!matches.length) continue;
      const before = tokens.slice(Math.max(0, s - 3), s).join(' ');
      let hint = hintPatterns.find(([, re]) => re.test(before))?.[0] || null;
      if (!hint && /^\d{4,}$/.test(key)) hint = 'locoId';
      if (hint) { // prefer the hinted role's column inside every sheet that has one
        const preferred = matches.filter((m) => m.sheet.roles[hint] === m.col), sheetsWithPref = new Set(preferred.map((m) => m.sheet));
        matches = [...preferred, ...matches.filter((m) => !sheetsWithPref.has(m.sheet))];
      }
      const first = matches[0], label = [...new Set(matches.map((m) => m.sheet.columns[m.col].label))].join(' / ');
      const ent = { key, display: displayOf(ds, first.sheet, first.col, key), label, matches, role: roleByIndex(first.sheet.roles).get(first.col) || null, isLoco: matches.some((m) => m.sheet.roles.locoId === m.col) };
      plan.entities.push(ent);
      entitySpans.push({ pos: s, end: s + n - 1, kind: 'ENTITY', entity: ent });
      for (let k = s; k < s + n; k++) { consumed[k] = true; boolAt[k] = null; }
    }
  }

  // 2. filler + residual runs (also check quoted phrases against exact entities first)
  const runs = []; let run = []; let runLocHint = false;
  const pushRun = () => {
    if (!run.length) return;
    runs.push({ tokens: run, exactPhrase: runLocHint && run.length >= 2 });
    run = []; runLocHint = false;
  };
  tokens.forEach((t, i) => {
    if (consumed[i] || boolAt[i]) { pushRun(); return; }
    if (stop[i]) {
      plan.ignored.push(t);
      if (!run.length && /^(location|station|stn|place|site)$/.test(t)) runLocHint = true;
      else { pushRun(); if (/^(location|station|stn|place|site)$/.test(t)) runLocHint = true; }
      return;
    }
    run.push({ raw: t, stem: stem(t), pos: i });
  });
  pushRun();
  for (const q of quoted) {
    const qKey = compact(q);
    let qMatches = qKey ? (vocab.get(qKey) || []).filter((m) => inScope.has(m.sheet)) : [];
    if (qMatches.length) {
      const preferred = qMatches.filter((m) => m.sheet.roles.location === m.col), sheetsWithPref = new Set(preferred.map((m) => m.sheet));
      if (preferred.length) qMatches = [...preferred, ...qMatches.filter((m) => !sheetsWithPref.has(m.sheet))];
      const first = qMatches[0], label = [...new Set(qMatches.map((m) => m.sheet.columns[m.col].label))].join(' / ');
      const ent = { key: qKey, display: displayOf(ds, first.sheet, first.col, qKey), label, matches: qMatches, role: roleByIndex(first.sheet.roles).get(first.col) || null, isLoco: qMatches.some((m) => m.sheet.roles.locoId === m.col) };
      plan.entities.push(ent);
      entitySpans.push({ pos: tokens.length + entitySpans.length, kind: 'ENTITY', entity: ent });
    } else {
      const qTokens = words(q).map((t, idx) => ({ raw: t, stem: stem(t), pos: tokens.length + 100 + idx }));
      if (qTokens.length) runs.push({ tokens: qTokens, exactPhrase: true });
    }
  }

  // 3. phrases (greedy, longest first, each must really occur in the data; quoted/location phrases stay intact)
  const matcher = createPhraseMatcher(ds, sheets);
  const phraseSpans = [];
  for (const rObj of runs) {
    const r = rObj.tokens;
    if (rObj.exactPhrase && r.length >= 2) {
      const seg2 = { raw: r.map((t) => t.raw).join(' '), stems: r.map((t) => t.stem) };
      seg2.concept = FAULT_CONCEPTS.find((c) => c.aliasStems.some((a) => a.join(' ') === seg2.stems.join(' '))) || null;
      if (matcher.exists(seg2)) { plan.segments.push(seg2); phraseSpans.push({ pos: r[0].pos, kind: 'PHRASE', segment: seg2 }); }
      else for (const t of r) plan.unknown.push(t.raw);
      continue;
    }
    for (let i = 0; i < r.length;) {
      let took = 0;
      for (let len = Math.min(MAX_NGRAM, r.length - i); len >= 1; len--) {
        const seg = r.slice(i, i + len), seg2 = { raw: seg.map((t) => t.raw).join(' '), stems: seg.map((t) => t.stem) };
        seg2.concept = FAULT_CONCEPTS.find((c) => c.aliasStems.some((a) => a.join(' ') === seg2.stems.join(' '))) || null;
        if (matcher.exists(seg2)) { plan.segments.push(seg2); phraseSpans.push({ pos: r[i].pos, kind: 'PHRASE', segment: seg2 }); took = len; break; }
      }
      if (!took) { plan.unknown.push(r[i].raw); i++; } else i += took;
    }
  }

  // Build structured Boolean AST from ordered operators + entities + phrases
  const stream = [];
  for (let i = 0; i < boolAt.length; i++) if (boolAt[i]) stream.push({ pos: i, kind: 'OP', op: boolAt[i] });
  for (const e of entitySpans) stream.push(e);
  for (const p of phraseSpans) stream.push(p);
  stream.sort((a, b) => a.pos - b.pos);
  const hasExplicitBool = stream.some((it) => it.kind === 'OP' && !['AND'].includes(it.op)) || stream.length >= 2 || /\b(and|or|not|except|excluding|exclude|only|neither|nor|either|without|but|never)\b/.test(low);
  if (stream.length && hasExplicitBool) {
    const parsedBool = buildBooleanAst(stream);
    if (parsedBool.error) plan.booleanError = parsedBool.error;
    else {
      plan.booleanAst = parsedBool.ast;
      plan.booleanText = formatAst(parsedBool.ast);
    }
  }

  const sortRoleMatch = low.match(/\bsort(?:ed)?\s+by\s+(zone|shed|division|class|location)\b/);
  if (sortRoleMatch) plan.sortByRole = sortRoleMatch[1];

  // 4. intent
  const locoKeys = new Set(plan.entities.filter((e) => e.isLoco).map((e) => e.key));
  const classKeys = new Set(plan.entities.filter((e) => e.role === 'class').map((e) => e.key));
  const roleCount = (r) => new Set(plan.entities.filter((e) => e.role === r).map((e) => e.key)).size;
  const roleSpecs = [
    { role: 'zone', mode: 'zone', re: /\bzones?\b/ },
    { role: 'division', mode: 'division', re: /\bdivisions?\b/ },
    { role: 'shed', mode: 'shed', re: /\b(sheds?|depots?)\b/ },
    { role: 'location', mode: 'location', re: /\b(stations?|locations?)\b/ },
    { role: 'class', mode: 'classes', re: /\bclass(es)?\b/ }
  ];
  const hasFaultConcept = plan.segments.some((s) => !!s.concept);
  const hasMostFaultsPerLoco = locoKeys.size === 0 && !RE_DEICTIC.test(low) && RE_LOCO_WORD.test(low) && RE_SUPERLATIVE.test(low) && (RE_FAULT_WORD.test(low) || /\b(no\.?|number|count|total)\b/.test(low)) && !/\b(across\s+all|common|top\s+\d+\s+.*faults?)\b/.test(low);
  const wantsFreq = RE_FREQ.test(low);
  const wantsAvg = /\b(average|avg)\b/.test(low);
  const wantsVariety = /\b(widest\s+variety|most\s+variety|variety\s+of\s+fault|(different|distinct|unique)\s+(types?\s+of\s+)?(faults?|failures?|defects?))\b/.test(low);
  const perLoco = !RE_DEICTIC.test(low) && ((RE_PER_LOCO.test(low) && !/\bacross\s+all\s+(loco(motive)?s?|engines?)\b/.test(low)) || hasMostFaultsPerLoco || (/\b(aggregate|group|total)\b/.test(low) && RE_LOCO_WORD.test(low) && /\b(by|per)\b/.test(low)) || (locoKeys.size === 0 && RE_LOCO_WORD.test(low) && hasFaultConcept && !/\b(percentage|percent|share)\b/.test(low)));
  const wantsCompare = /\b(compare|comparison|difference|diff|versus|vs)\b/.test(low);
  const hasBoolNegOrOnly = (node) => {
    if (!node) return false;
    if (node.type === 'NOT' || node.type === 'ONLY') return true;
    return hasBoolNegOrOnly(node.left) || hasBoolNegOrOnly(node.right) || hasBoolNegOrOnly(node.child);
  };
  const extractExcludedEntities = (node, out = []) => {
    if (!node) return out;
    if (node.type === 'NOT') {
      if (node.child?.type === 'ENTITY') out.push(node.child.entity);
      else if (node.child?.type === 'OR') {
        const collectOrEnts = (n) => {
          if (!n) return;
          if (n.type === 'ENTITY') out.push(n.entity);
          else if (n.type === 'OR') { collectOrEnts(n.left); collectOrEnts(n.right); }
        };
        collectOrEnts(node.child);
      }
      return out;
    }
    extractExcludedEntities(node.left, out);
    extractExcludedEntities(node.right, out);
    return out;
  };
  const stripEntityNots = (node) => {
    if (!node) return null;
    if (node.type === 'NOT' && (node.child?.type === 'ENTITY' || node.child?.type === 'OR')) {
      const onlyEnts = (n) => n?.type === 'ENTITY' || (n?.type === 'OR' && onlyEnts(n.left) && onlyEnts(n.right));
      if (onlyEnts(node.child)) return null;
    }
    if (node.type === 'AND') {
      const l = stripEntityNots(node.left), r = stripEntityNots(node.right);
      if (!l) return r;
      if (!r) return l;
      return { type: 'AND', left: l, right: r };
    }
    return node;
  };

  const matchedRole = roleSpecs.find((sp) => {
    const cnt = roleCount(sp.role);
    const hasExcludedForRole = extractExcludedEntities(plan.booleanAst).some((e) => e.role === sp.role);
    if (cnt >= 2 && !hasExcludedForRole && (wantsCompare || (sp.re.test(low) && (wantsFreq || RE_SUPERLATIVE.test(low) || wantsVariety)))) return true;
    if (locoKeys.size === 0 && (cnt === 0 || hasExcludedForRole) && !plan.negateEntities && !plan.sortByRole && !/\bmore\s+than\s+(one|1)\s+(?:railway\s+)?zone\b/.test(low) && !/\bmultiple\s+(locations?|stations?|zones?)\b/.test(low) && sp.re.test(low) && /\b(which|what|show|all|top|bottom|compare|per|by|each|every|average|avg)\b/.test(low) && (wantsFreq || RE_SUPERLATIVE.test(low) || RE_FAULT_WORD.test(low) || plan.countFilter !== null || wantsAvg || wantsVariety || hasFaultConcept || hasExcludedForRole || /\brecords?\b/.test(low))) return true;
    return false;
  });
  if (plan.unsupportedReason) {
    plan.aggregate = null;
  } else if (/\bnever\b/.test(low) && /\b(occur|occurred|happened|seen|found|in)\b/.test(low)) {
    plan.aggregate = 'faults';
    plan.booleanAst = null;
    if (plan.entities.length > 0) plan.negateEntities = true;
    else if (/\b(zone|shed|station|location|class)\b/.test(low)) plan.needsZone = true;
  } else if (/\boverall\s+summary\b|\bsummary\s+of\s+(all\s+)?(uploaded\s+)?(excel\s+)?files\b/.test(low)) {
    plan.aggregate = 'overall_summary';
  } else if (/\b(columns?|fields?)\b.*\b(missing|blank|empty)\b|\b(missing|blank|empty)\s+(information|values?|data|cells?)\b/.test(low)) {
    plan.aggregate = 'missing_columns';
  } else if (/\bconflicting?\b|\bconflicts?\b/.test(low) && RE_LOCO_WORD.test(low)) {
    plan.aggregate = 'conflicting_locos';
  } else if (/\bduplicates?\b/.test(low)) {
    plan.aggregate = 'duplicate_records';
  } else if (RE_LOCO_WORD.test(low) && /\b(serious|critical|severe)\b/.test(low)) {
    plan.aggregate = 'serious_faults';
  } else if (RE_LOCO_WORD.test(low) && /\b(unusually\s+high|outliers?|anomal)/.test(low) && /\bclass\b/.test(low)) {
    plan.aggregate = 'class_outliers';
    plan.unknown = plan.unknown.filter((u) => u !== 'high');
  } else if (/\b(unusual|anomal|weird|strange)\b/.test(low) && plan.entities.length > 0) {
    plan.aggregate = 'zone_anomalies';
  } else if (RE_DEICTIC.test(low) && /\bwhy\b/.test(low) && /\b(highest|most)\b/.test(low)) {
    if (context?.loco?.value) {
      const key = compact(context.loco.value), matches = (vocab.get(key) || []).filter((m) => inScope.has(m.sheet) && m.sheet.roles.locoId === m.col);
      if (matches.length) { plan.entities.push({ key, display: String(context.loco.value), label: [...new Set(matches.map((m) => m.sheet.columns[m.col].label))].join(' / '), matches, role: 'locoId', isLoco: true, fromContext: true }); plan.aggregate = 'single_loco'; plan.contextLoco = true; plan.explainTopLoco = true; }
      else { plan.aggregate = 'fleet'; plan.explainTopLoco = true; }
    } else {
      plan.aggregate = 'fleet';
      plan.explainTopLoco = true;
    }
  } else if (RE_LOCO_WORD.test(low) && /\b(investigat|priorit)/.test(low)) {
    plan.aggregate = 'fleet';
    plan.investigateFirst = true;
  } else if (RE_LOCO_WORD.test(low) && /\b(more\s+than\s+(one|1)\s+(?:railway\s+)?zone|multiple\s+(?:railway\s+)?zones?)\b/.test(low)) {
    plan.aggregate = 'multi_zone_locos';
  } else if (RE_LOCO_WORD.test(low) && (/\b(same|identical)\s+fault\b.*\bmultiple\s+(locations?|stations?)\b/.test(low) || /\bmultiple\s+(locations?|stations?)\b.*\b(same|identical)\s+fault\b/.test(low))) {
    plan.aggregate = 'multi_loc_fault';
  } else if (RE_LOCO_WORD.test(low) && plan.booleanAst && hasBoolNegOrOnly(plan.booleanAst)) {
    plan.aggregate = 'fleet';
    plan.locoBooleanMode = true;
  } else if (RE_LOCO_WORD.test(low) && plan.segments.length > 0 && /\b(have\s+no|with\s+no|without|zero)\b/.test(low)) {
    plan.aggregate = 'fleet';
    plan.negateSegments = true;
  } else if (RE_LOCO_WORD.test(low) && plan.countFilter?.min !== null && plan.countFilter?.max !== null && plan.segments.length > 0 && /\b(but|and)\b.*\b(fewer|less|under|below|at\s+most)\b/.test(low)) {
    plan.aggregate = 'fleet';
    plan.compoundLocoFilter = { totalMin: plan.countFilter.min, segMax: plan.countFilter.max };
    plan.countFilter = null;
  } else if (RE_LOCO_WORD.test(low) && plan.segments.length >= 2 && (/\bboth\b/.test(low) || /\beither\b/.test(low) || /\bor\b/.test(low) || /\band\b/.test(low))) {
    plan.aggregate = 'fleet';
    plan.segmentLogic = (/\b(either|or)\b/.test(low) && !/\bboth\b/.test(low)) ? 'or' : 'loco_and';
  } else if (/\bbefore\b.*\bafter\b|\bafter\b.*\bbefore\b/.test(low) || (plan.splitDate && /\b(before|after)\b/.test(low))) {
    plan.aggregate = 'before_after';
    if (!plan.splitDate) plan.needsDate = true;
  } else if (/\b(average|mean)\s+time\s+between\b|\btime\s+between\s+(two\s+)?faults?\b/.test(low)) {
    plan.aggregate = 'mtbf';
  } else if (/\bconsecutive\s+days?\b/.test(low)) {
    plan.aggregate = 'consecutive_days';
  } else if (plan.windowDays !== null) {
    plan.aggregate = 'repeated_window';
  } else if (/\bzone\b/.test(low) && /\b(increase|increased|growth|rise|higher)\b/.test(low) && /\bprevious\s+month\b/.test(low)) {
    plan.aggregate = 'zone_mom';
  } else if (/\b(each\s+month|per\s+month|monthly|every\s+month|which\s+month)\b/.test(low) || (plan.months?.length >= 2 && (wantsCompare || wantsFreq || RE_FAULT_WORD.test(low)))) {
    plan.aggregate = 'monthly';
    if (plan.months?.length >= 2) plan.compare = true;
    if (RE_SUPERLATIVE.test(low)) plan.sortByCount = true;
  } else if (plan.lastDays !== null && !wantsFreq && !RE_LOCO_WORD.test(low)) {
    plan.aggregate = null;
  } else if (/\bidentical\b.*\b(fault\s*)?patterns?\b|\b(same|identical)\s+fault\s+patterns?\b/.test(low)) {
    plan.aggregate = 'patterns';
  } else if (/\b(loco(motive)?s?|engines?)\b.*\b(same|shared)\s+(fault|defect|issue|incident)s?\b|\bexperienced\s+the\s+same\s+(fault|defect|issue|incident)\b/.test(low)) {
    plan.aggregate = 'shared_faults';
  } else if (matchedRole && !(plan.countFilter !== null && RE_LOCO_WORD.test(low) && roleCount(matchedRole.role) === 1)) {
    plan.aggregate = matchedRole.mode;
    if (roleCount(matchedRole.role) >= 2) plan.compare = true;
    if (wantsAvg) plan.wantsAvg = true;
    if (wantsVariety) plan.sortByDistinct = true;
  } else if ((locoKeys.size >= 2 && (wantsCompare || RE_FAULT_WORD.test(low) || /\b(more|less|fewer|higher|lower)\b/.test(low))) || (locoKeys.size < 2 && RE_LOCO_WORD.test(low) && /\b(two|between)\b/.test(low) && /\b(compare|difference|diff)\b/.test(low))) {
    plan.aggregate = 'fleet';
    if (locoKeys.size >= 2) plan.compare = true;
    else plan.needsTwoLocos = true;
  } else if (RE_LOCO_WORD.test(low) && /\b(different|distinct|unique)\s+(types?\s+of\s+)?(faults?|failures?|defects?|issues?)\b/.test(low)) {
    plan.aggregate = 'fleet';
    plan.sortByDistinct = true;
    if (plan.countFilter !== null) plan.filterByDistinct = true;
  } else if (plan.paretoPct !== null) {
    plan.aggregate = 'faults';
  } else if (plan.countFilter !== null) {
    plan.aggregate = RE_LOCO_WORD.test(low) && !/\b(which|show)\s+faults?\b/.test(low) ? 'fleet' : 'faults';
  } else if (/\b(how many|number of|count of)\s+(different|distinct|unique)\s+(types?\s+of\s+)?(faults?|failures?|defects?|issues?)\b/.test(low)) {
    plan.distinctCount = true;
    plan.aggregate = 'faults';
  } else if (/\b(what|which)\s+(percentage|percent|share)\b|\b(percentage|percent|share)\s+of\s+(total|all|recorded)\b/.test(low) && (plan.segments.length > 0 || plan.entities.length > 0)) {
    plan.percentOfTotal = true;
    plan.aggregate = 'faults';
  } else if (perLoco || (locoKeys.size === 0 && /\b(show|list|find|get)\s+(all\s+)?(the\s+)?loco(motive)?s?\b/.test(low) && plan.entities.length > 0)) {
    plan.aggregate = 'fleet';
    if (limitIsFaultScope && plan.limit) { plan.faultLimit = plan.limit; plan.limit = null; }
  } else if (wantsFreq || /\baggregate\b/.test(low) || (locoKeys.size === 1 && hasFaultConcept)) {
    if (locoKeys.size === 1) plan.aggregate = 'single_loco';
    else if (locoKeys.size === 0 && RE_DEICTIC.test(low)) {
      if (context?.loco?.value) {
        const key = compact(context.loco.value), matches = (vocab.get(key) || []).filter((m) => inScope.has(m.sheet) && m.sheet.roles.locoId === m.col);
        if (matches.length) { plan.entities.push({ key, display: String(context.loco.value), label: [...new Set(matches.map((m) => m.sheet.columns[m.col].label))].join(' / '), matches, role: 'locoId', isLoco: true, fromContext: true }); plan.aggregate = 'single_loco'; plan.contextLoco = true; }
        else plan.aggregate = 'single_loco', plan.needsLoco = true;
      } else plan.aggregate = 'single_loco', plan.needsLoco = true;
    } else plan.aggregate = 'faults';
  }
  const nothing = !plan.entities.length && !plan.segments.length && !plan.unknown.length && plan.lastDays === null && !plan.months?.length && !plan.booleanAst;
  if (nothing && !plan.aggregate && !plan.unsupportedReason) { if (RE_ALL.test(low)) plan.listAll = true; else plan.clarify = true; }

  // Role-level entity exclusions (e.g. "zones excluding SR ...", "classes excluding WAG-9")
  if (plan.booleanAst && ['zone', 'division', 'shed', 'location', 'classes'].includes(plan.aggregate)) {
    const ex = extractExcludedEntities(plan.booleanAst);
    if (ex.length) {
      plan.excludeEntities = ex;
      const exKeys = new Set(ex.map((e) => `${e.label}|${e.key}`));
      plan.entities = plan.entities.filter((e) => !exKeys.has(`${e.label}|${e.key}`));
      plan.booleanAst = stripEntityNots(plan.booleanAst);
    }
  }

  // Contradiction detection (skip same-role conflict when comparing entities or using OR)
  if (!plan.compare) {
    plan.contradictions = detectContradictions(plan.booleanAst, plan.countFilter, { locoLevel: plan.aggregate === 'fleet' || plan.locoBooleanMode });
  } else {
    plan.booleanAst = null;
  }
  plan.matcher = matcher;
  return plan;
}

// ------------------------------------------------------------------ phrase matching
function createPhraseMatcher(ds, sheets) {
  const cache = new Map();
  const rowsFor = (sheet, seg) => {
    const id = `${sheet.key}|${seg.stems.join(' ')}|${seg.concept ? seg.concept.id : ''}`;
    let mask = cache.get(id);
    if (mask) return mask;
    mask = new Uint8Array(sheet.count);
    const mark = (stemList, cols) => { const needle = phraseNeedle(stemList); for (const col of cols) { const hay = stemsOf(ds, sheet, col); for (let i = 0; i < hay.length; i++) if (!mask[i] && hay[i].includes(needle)) mask[i] = 1; } };
    const all = sheet.columns.map((_, i) => i);
    mark(seg.stems, all);
    if (seg.concept) {
      const faultCols = [sheet.roles.faultText, sheet.roles.faultCode].filter((c) => c !== undefined);
      for (const e of seg.concept.expandStems) mark(e, faultCols.length ? faultCols : all);
    }
    cache.set(id, mask); return mask;
  };
  return {
    rowsFor,
    exists(seg) { for (const s of sheets) { const m = rowsFor(s, seg); for (let i = 0; i < m.length; i++) if (m[i]) return true; } return false; }
  };
}

// ------------------------------------------------------------------ execution
/** Rows (global positions) matching every entity filter and every phrase, per sheet in scope. */
export function executePlan(ds, plan, { skipEntities = [], skipSegments = [], ignoreUnknown = false } = {}) {
  const indexes = [];
  if (plan.clarify || plan.unsupportedReason || plan.booleanError || plan.contradictions?.length || (plan.unknown.length && !ignoreUnknown)) return { indexes, perSheet: new Map() };
  let minDay = null, maxDay = null;
  if (plan.lastDays !== null) {
    for (const sheet of plan.sheets) {
      const dCol = sheet.roles.date; if (dCol === undefined) continue;
      for (let i = 0; i < sheet.count; i++) {
        const dt = parseCellDate(rawAt(ds, sheet, dCol, i));
        if (dt) { const di = dayIndex(dt); if (maxDay === null || di > maxDay) maxDay = di; }
      }
    }
    if (maxDay !== null) minDay = maxDay - (plan.lastDays - 1);
  }
  const monthSet = plan.months?.length ? new Set(plan.months) : null;
  const entityMaskFor = (sheet, ent) => {
    const out = new Uint8Array(sheet.count);
    const cols = [...new Set(ent.matches.filter((m) => m.sheet === sheet).map((m) => m.col))];
    for (const col of cols) {
      const keys = keysOf(ds, sheet, col);
      for (let i = 0; i < keys.length; i++) if (keys[i] === ent.key) out[i] = 1;
    }
    return out;
  };
  const phraseMaskFor = (sheet, seg) => plan.matcher.rowsFor(sheet, seg);
  const useBoolRowAst = plan.booleanAst && !plan.locoBooleanMode && !plan.compare && !skipEntities.length && !skipSegments.length;

  const perSheet = new Map();
  for (const sheet of plan.sheets) {
    let mask;
    if (useBoolRowAst) {
      mask = evaluateRowMask(plan.booleanAst, sheet, { entityMaskFor, phraseMaskFor });
    } else {
      mask = new Uint8Array(sheet.count).fill(1);
      let alive = true;
      // Entities that refer to the same column (same header label) are alternatives (OR); different columns must all hold (AND).
      // A value that does not exist in this sheet simply contributes nothing; the sheet is only dead if NO alternative of a group exists here.
      const groups = new Map();
      plan.entities.forEach((e, ei) => {
        if (skipEntities.includes(ei)) return;
        const cols = [...new Set(e.matches.filter((m) => m.sheet === sheet).map((m) => m.col))];
        const g = groups.get(e.label) || groups.set(e.label, []).get(e.label);
        if (cols.length) g.push({ e, cols });
      });
      for (const list of groups.values()) if (!list.length) alive = false;
      if (!alive) continue;
      for (const list of groups.values()) {
        const test = new Uint8Array(sheet.count);
        for (const { e, cols } of list) for (const col of cols) { const keys = keysOf(ds, sheet, col); for (let i = 0; i < keys.length; i++) if (keys[i] === e.key) test[i] = 1; }
        for (let i = 0; i < mask.length; i++) mask[i] &= test[i];
      }
      if (plan.segments.length) {
        if (plan.segmentLogic === 'or') {
          const segMask = new Uint8Array(sheet.count);
          plan.segments.forEach((seg, si) => { if (skipSegments.includes(si)) return; const m = plan.matcher.rowsFor(sheet, seg); for (let i = 0; i < segMask.length; i++) segMask[i] |= m[i]; });
          for (let i = 0; i < mask.length; i++) mask[i] &= segMask[i];
        } else {
          plan.segments.forEach((seg, si) => { if (skipSegments.includes(si)) return; const m = plan.matcher.rowsFor(sheet, seg); for (let i = 0; i < mask.length; i++) mask[i] &= m[i]; });
        }
      }
    }
    if (minDay !== null || monthSet) {
      const dCol = sheet.roles.date;
      if (dCol === undefined) continue;
      for (let i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        const dt = parseCellDate(rawAt(ds, sheet, dCol, i));
        if (!dt) { mask[i] = 0; continue; }
        if (minDay !== null) { const di = dayIndex(dt); if (di < minDay || di > maxDay) mask[i] = 0; }
        if (monthSet && !monthSet.has(dt.getUTCMonth())) mask[i] = 0;
      }
    }
    let c = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) { indexes.push(sheet.start + i); c++; }
    if (c) perSheet.set(sheet.key, c);
  }
  return { indexes, perSheet };
}

/** When nothing matched: how many records each individual condition matches, so the answer can be specific. */
export function diagnose(ds, plan) {
  const out = [];
  plan.entities.forEach((e, ei) => { const only = executePlan(ds, { ...plan, segments: [], booleanAst: null }, { ignoreUnknown: true, skipEntities: plan.entities.map((_, k) => k).filter((k) => k !== ei) }); out.push({ kind: 'entity', label: e.label, value: e.display, count: only.indexes.length }); });
  plan.segments.forEach((s, si) => { const only = executePlan(ds, { ...plan, entities: [], booleanAst: null }, { ignoreUnknown: true, skipSegments: plan.segments.map((_, k) => k).filter((k) => k !== si) }); out.push({ kind: 'phrase', value: s.raw, count: only.indexes.length }); });
  for (const u of plan.unknown) out.push({ kind: 'unknown', value: u, count: 0 });
  return out;
}

export function distinctLocos(ds, indexes) {
  const seen = new Map();
  for (const i of indexes) {
    const sheet = ds.sheetOf(i), col = sheet.roles.locoId; if (col === undefined) continue;
    const idKey = compact(ds.records[i][sheet.columns[col].key || sheet.columns[col].label]); if (!idKey) continue;
    const cls = sheet.roles.class !== undefined ? compact(ds.records[i][sheet.columns[sheet.roles.class].key || sheet.columns[sheet.roles.class].label]) : '';
    const k = `${idKey}|${cls}`;
    if (!seen.has(k)) seen.set(k, { value: String(ds.records[i][sheet.columns[col].key || sheet.columns[col].label]).trim(), label: sheet.columns[col].label, class: cls ? String(ds.records[i][sheet.columns[sheet.roles.class].key || sheet.columns[sheet.roles.class].label]).trim() : '' });
  }
  return seen;
}

/** Human-readable description of how the question was understood (shown to the user). */
export function interpretation(plan) {
  return {
    filters: plan.entities.map((e) => ({ label: e.label, value: e.display, role: e.role, fromContext: !!e.fromContext })),
    terms: plan.segments.map((s) => ({ text: s.raw, semantic: s.concept ? s.concept.expand.slice(0, 6) : null })),
    ignored: [...new Set(plan.ignored)],
    unknown: plan.unknown
  };
}
