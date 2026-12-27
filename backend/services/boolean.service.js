/**
 * Structured Boolean expression parser, contradiction detector, and evaluator.
 *
 * Operator precedence (highest -> lowest):
 *   1. Parentheses: ( ... )
 *   2. ONLY (unary, locomotive-level exclusivity)
 *   3. NOT / NO / WITHOUT / NEVER / EXCEPT / EXCLUDING / OTHER THAN (unary negation)
 *   4. AND / BUT (binary conjunction)
 *   5. OR (binary disjunction)
 *
 * Special multi-word constructs normalized during parsing:
 *   - NEITHER A NOR B       -> AND(NOT(A), NOT(B))
 *   - EITHER A OR B         -> OR(A, B)
 *   - EXCEPT A, BUT INCLUDE IT IF B -> OR(NOT(A), AND(A, B))
 *   - A EXCEPT B            -> AND(A, NOT(B))
 */

export function makeEntityNode(entity) { return { type: 'ENTITY', entity }; }
export function makePhraseNode(segment) { return { type: 'PHRASE', segment }; }
export function makeNotNode(child) { return { type: 'NOT', child }; }
export function makeOnlyNode(child) { return { type: 'ONLY', child }; }
export function makeAndNode(left, right) { return { type: 'AND', left, right }; }
export function makeOrNode(left, right) { return { type: 'OR', left, right }; }

export function formatAst(node) {
  if (!node) return '';
  switch (node.type) {
    case 'ENTITY': return `${node.entity.label}=${node.entity.display}`;
    case 'PHRASE': return `"${node.segment.raw}"`;
    case 'NOT': return `NOT(${formatAst(node.child)})`;
    case 'ONLY': return `ONLY(${formatAst(node.child)})`;
    case 'AND': return `(${formatAst(node.left)} AND ${formatAst(node.right)})`;
    case 'OR': return `(${formatAst(node.left)} OR ${formatAst(node.right)})`;
    default: return '';
  }
}

/**
 * Parse a flat sequence of items:
 *   { kind: 'OP', op: 'LPAREN'|'RPAREN'|'AND'|'OR'|'NOT'|'ONLY'|'NEITHER'|'NOR'|'EITHER'|'EXCEPT'|'INCLUDE_IF' }
 *   { kind: 'ENTITY', entity }
 *   { kind: 'PHRASE', segment }
 * Returns { ast, error } (null ast if empty).
 */
export function buildBooleanAst(items) {
  if (!items || !items.length) return { ast: null, error: null };

  // Pre-pass 1: resolve "EXCEPT <X> ... INCLUDE_IF <Y>" -> [NOT, X, OR, LPAREN, X, AND, Y, RPAREN]
  const expanded = [];
  let lastExcepted = null;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === 'OP' && it.op === 'EXCEPT') {
      // Collect the operand (and any NOT/ONLY prefix) that follows EXCEPT
      let j = i + 1;
      const slice = [];
      while (j < items.length && items[j].kind === 'OP' && (items[j].op === 'NOT' || items[j].op === 'ONLY')) {
        slice.push(items[j]); j++;
      }
      if (j < items.length && (items[j].kind === 'ENTITY' || items[j].kind === 'PHRASE')) {
        slice.push(items[j]);
        lastExcepted = slice;
      }
      // If there was a preceding operand/group right before EXCEPT, insert AND
      const prev = expanded.at(-1);
      if (prev && (prev.kind === 'ENTITY' || prev.kind === 'PHRASE' || (prev.kind === 'OP' && prev.op === 'RPAREN'))) {
        expanded.push({ kind: 'OP', op: 'AND' });
      }
      // Handle "excluding/other than A and B" -> NOT(A OR B)
      const listEnd = i + 1;
      if (listEnd + 2 < items.length && (items[listEnd].kind === 'ENTITY' || items[listEnd].kind === 'PHRASE') && items[listEnd + 1]?.kind === 'OP' && items[listEnd + 1].op === 'AND' && (items[listEnd + 2]?.kind === 'ENTITY' || items[listEnd + 2]?.kind === 'PHRASE')) {
        expanded.push({ kind: 'OP', op: 'NOT' }, { kind: 'OP', op: 'LPAREN' }, items[listEnd], { kind: 'OP', op: 'OR' }, items[listEnd + 2], { kind: 'OP', op: 'RPAREN' });
        i = listEnd + 2;
        continue;
      }
      expanded.push({ kind: 'OP', op: 'NOT' });
      continue;
    }
    if (it.kind === 'OP' && it.op === 'INCLUDE_IF' && lastExcepted) {
      // Replace trailing AND if "but include it if" emitted AND before INCLUDE_IF
      if (expanded.at(-1)?.kind === 'OP' && expanded.at(-1).op === 'AND') expanded.pop();
      expanded.push({ kind: 'OP', op: 'OR' }, { kind: 'OP', op: 'LPAREN' }, ...lastExcepted, { kind: 'OP', op: 'AND' });
      // Wrap the remaining condition until next OR/RPAREN/end in RPAREN after collecting
      const restStart = i + 1;
      let k = restStart;
      while (k < items.length && !(items[k].kind === 'OP' && items[k].op === 'RPAREN')) {
        expanded.push(items[k]); k++;
      }
      expanded.push({ kind: 'OP', op: 'RPAREN' });
      i = k - 1;
      lastExcepted = null;
      continue;
    }
    expanded.push(it);
  }

  // Pre-pass 2: normalize NEITHER A NOR B -> NOT A AND NOT B, drop EITHER, and insert implicit AND between adjacent operands
  const tokens = [];
  let inNeither = false;
  for (let i = 0; i < expanded.length; i++) {
    const cur = expanded[i];
    if (cur.kind === 'OP' && cur.op === 'EITHER') continue;
    if (cur.kind === 'OP' && cur.op === 'NEITHER') {
      inNeither = true;
      const prev = tokens.at(-1);
      if (prev && (prev.kind === 'ENTITY' || prev.kind === 'PHRASE' || (prev.kind === 'OP' && prev.op === 'RPAREN'))) {
        tokens.push({ kind: 'OP', op: 'AND' });
      }
      tokens.push({ kind: 'OP', op: 'NOT' });
      continue;
    }
    if (cur.kind === 'OP' && cur.op === 'NOR') {
      inNeither = false;
      tokens.push({ kind: 'OP', op: 'AND' }, { kind: 'OP', op: 'NOT' });
      continue;
    }
    const prev = tokens.at(-1);
    const curStartsPrimary = cur.kind === 'ENTITY' || cur.kind === 'PHRASE' || (cur.kind === 'OP' && (cur.op === 'LPAREN' || cur.op === 'NOT' || cur.op === 'ONLY'));
    const prevEndsPrimary = prev && (prev.kind === 'ENTITY' || prev.kind === 'PHRASE' || (prev.kind === 'OP' && prev.op === 'RPAREN'));
    if (prevEndsPrimary && curStartsPrimary) {
      tokens.push({ kind: 'OP', op: 'AND' });
    }
    tokens.push(cur);
  }
  void inNeither;

  // Recursive descent parser: Or -> And -> Unary -> Primary
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++];

  function parseOr() {
    let left = parseAnd();
    if (!left) return null;
    while (peek()?.kind === 'OP' && peek().op === 'OR') {
      consume();
      const right = parseAnd();
      if (!right) throw new Error('Malformed Boolean expression: missing operand after OR.');
      left = makeOrNode(left, right);
    }
    return left;
  }

  function parseAnd() {
    let left = parseUnary();
    if (!left) return null;
    while (peek()?.kind === 'OP' && peek().op === 'AND') {
      consume();
      const right = parseUnary();
      if (!right) throw new Error('Malformed Boolean expression: missing operand after AND.');
      left = makeAndNode(left, right);
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t?.kind === 'OP' && t.op === 'NOT') {
      consume();
      const child = parseUnary();
      if (!child) throw new Error('Malformed Boolean expression: missing operand after NOT.');
      return makeNotNode(child);
    }
    if (t?.kind === 'OP' && t.op === 'ONLY') {
      consume();
      const child = parseUnary();
      if (!child) throw new Error('Malformed Boolean expression: missing operand after ONLY.');
      return makeOnlyNode(child);
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (!t) return null;
    if (t.kind === 'OP' && t.op === 'LPAREN') {
      consume();
      const inner = parseOr();
      if (peek()?.kind !== 'OP' || peek().op !== 'RPAREN') {
        throw new Error('Malformed Boolean expression: unmatched opening parenthesis.');
      }
      consume();
      return inner;
    }
    if (t.kind === 'ENTITY') { consume(); return makeEntityNode(t.entity); }
    if (t.kind === 'PHRASE') { consume(); return makePhraseNode(t.segment); }
    throw new Error(`Malformed Boolean expression: unexpected token ${t.op || t.kind}.`);
  }

  try {
    // Strip leading/trailing binary operators gracefully if natural language left a dangling connector
    while (tokens.length && tokens[0].kind === 'OP' && (tokens[0].op === 'AND' || tokens[0].op === 'OR')) tokens.shift();
    while (tokens.length && tokens.at(-1).kind === 'OP' && ['AND', 'OR', 'NOT', 'ONLY'].includes(tokens.at(-1).op)) tokens.pop();
    if (!tokens.length) return { ast: null, error: null };
    const ast = parseOr();
    if (pos < tokens.length) throw new Error('Malformed Boolean expression: trailing tokens.');
    return { ast, error: null };
  } catch (err) {
    return { ast: null, error: err.message };
  }
}

/** Collect top-level conjunctive (AND) terms from an AST. */
function flattenAnd(node, out = []) {
  if (!node) return out;
  if (node.type === 'AND') { flattenAnd(node.left, out); flattenAnd(node.right, out); }
  else out.push(node);
  return out;
}

function atomKey(node) {
  if (node.type === 'ENTITY') return `E:${node.entity.label}:${node.entity.key}`;
  if (node.type === 'PHRASE') return `P:${node.segment.concept?.id || node.segment.stems.join(' ')}`;
  return null;
}

const SINGLE_VALUE_ROLES = new Set(['locoId', 'class', 'location', 'shed', 'zone', 'division']);

/**
 * Detect genuine contradictions before execution:
 *   1. Numeric bound contradiction: min > max (e.g., > 100 and < 10)
 *   2. Direct logical contradiction: X AND NOT(X) in top-level conjunction
 *   3. Same single-value role contradiction: e.g. Class = WAP-7 AND Class = WAG-9
 */
export function detectContradictions(ast, countFilter = null, { locoLevel = false } = {}) {
  const issues = [];
  if (countFilter && countFilter.min !== null && countFilter.max !== null && countFilter.min > countFilter.max) {
    issues.push(`Impossible count range: at least ${countFilter.min} and at most ${countFilter.max}.`);
  }
  if (!ast) return issues;

  const terms = flattenAnd(ast);
  const pos = new Map();
  const neg = new Map();
  const roleEntities = new Map();

  for (const t of terms) {
    if (t.type === 'NOT') {
      const k = atomKey(t.child);
      if (k) neg.set(k, t.child);
    } else if (t.type === 'ONLY') {
      const k = atomKey(t.child);
      if (k) pos.set(k, t.child);
    } else {
      const k = atomKey(t);
      if (k) pos.set(k, t);
      if (t.type === 'ENTITY' && t.entity.role && SINGLE_VALUE_ROLES.has(t.entity.role)) {
        // In loco-level mode, a single loco can visit multiple stations/zones, but cannot have two classes at row level
        if (!locoLevel || t.entity.role === 'class' || t.entity.role === 'locoId') {
          const list = roleEntities.get(t.entity.role) || [];
          if (!list.some((e) => e.key === t.entity.key)) list.push(t.entity);
          roleEntities.set(t.entity.role, list);
        }
      }
    }
  }

  for (const [k, node] of pos) {
    if (neg.has(k)) {
      issues.push(`Same condition (${formatAst(node)}) is both required and excluded.`);
    }
  }

  for (const [role, list] of roleEntities) {
    if (list.length >= 2) {
      issues.push(`Conflicting ${role} filters: ${list.map((e) => `${e.label} = ${e.display}`).join(' AND ')}.`);
    }
  }

  return issues;
}

/**
 * Evaluate a Boolean AST at ROW level on a single sheet.
 * Returns a Uint8Array mask of length `sheet.count`.
 */
export function evaluateRowMask(ast, sheet, { entityMaskFor, phraseMaskFor }) {
  if (!ast) return new Uint8Array(sheet.count).fill(1);
  switch (ast.type) {
    case 'ENTITY': return entityMaskFor(sheet, ast.entity);
    case 'PHRASE': return phraseMaskFor(sheet, ast.segment);
    case 'ONLY': return evaluateRowMask(ast.child, sheet, { entityMaskFor, phraseMaskFor });
    case 'NOT': {
      const c = evaluateRowMask(ast.child, sheet, { entityMaskFor, phraseMaskFor });
      const out = new Uint8Array(sheet.count);
      for (let i = 0; i < c.length; i++) out[i] = c[i] ? 0 : 1;
      return out;
    }
    case 'AND': {
      const l = evaluateRowMask(ast.left, sheet, { entityMaskFor, phraseMaskFor });
      const r = evaluateRowMask(ast.right, sheet, { entityMaskFor, phraseMaskFor });
      const out = new Uint8Array(sheet.count);
      for (let i = 0; i < out.length; i++) out[i] = l[i] & r[i];
      return out;
    }
    case 'OR': {
      const l = evaluateRowMask(ast.left, sheet, { entityMaskFor, phraseMaskFor });
      const r = evaluateRowMask(ast.right, sheet, { entityMaskFor, phraseMaskFor });
      const out = new Uint8Array(sheet.count);
      for (let i = 0; i < out.length; i++) out[i] = l[i] | r[i];
      return out;
    }
    default: return new Uint8Array(sheet.count).fill(1);
  }
}

/**
 * Evaluate a Boolean AST at LOCOMOTIVE level over candidate row indexes.
 * - ENTITY / PHRASE: loco has >= 1 row matching the predicate
 * - NOT(X):          loco has 0 rows matching X (or does not satisfy X)
 * - ONLY(X):         loco has >= 1 row matching X AND 0 rows NOT matching X
 * - AND(L, R):       loco satisfies L AND R
 * - OR(L, R):        loco satisfies L OR R
 *
 * Returns Set of matching loco keys (`idKey|clsKey`).
 */
export function evaluateLocoAst(ast, ds, candidateIndexes, { locoKeyAt, sheetRowMatches }) {
  const allLocos = new Set();
  const locoRows = new Map();
  for (const i of candidateIndexes) {
    const lk = locoKeyAt(ds, i);
    if (!lk) continue;
    allLocos.add(lk);
    let arr = locoRows.get(lk);
    if (!arr) locoRows.set(lk, (arr = []));
    arr.push(i);
  }
  if (!ast) return allLocos;

  function evalNode(node) {
    switch (node.type) {
      case 'ENTITY':
      case 'PHRASE': {
        const matched = new Set();
        const maskBySheet = sheetRowMatches(node);
        for (const [lk, idxs] of locoRows) {
          for (const i of idxs) {
            const sh = ds.sheetOf(i);
            const m = maskBySheet.get(sh.key);
            if (m && m[i - sh.start]) { matched.add(lk); break; }
          }
        }
        return matched;
      }
      case 'NOT': {
        const inner = evalNode(node.child);
        const out = new Set();
        for (const lk of allLocos) if (!inner.has(lk)) out.add(lk);
        return out;
      }
      case 'ONLY': {
        // Every row of the loco must match `node.child` (and loco must have >= 1 row)
        const maskBySheet = new Map();
        for (const sh of ds.sheets) {
          maskBySheet.set(sh.key, evaluateRowMask(node.child, sh, {
            entityMaskFor: (s, ent) => sheetRowMatches({ type: 'ENTITY', entity: ent }).get(s.key) || new Uint8Array(s.count),
            phraseMaskFor: (s, seg) => sheetRowMatches({ type: 'PHRASE', segment: seg }).get(s.key) || new Uint8Array(s.count)
          }));
        }
        const out = new Set();
        for (const [lk, idxs] of locoRows) {
          if (!idxs.length) continue;
          let allMatch = true;
          for (const i of idxs) {
            const sh = ds.sheetOf(i);
            const m = maskBySheet.get(sh.key);
            if (!m || !m[i - sh.start]) { allMatch = false; break; }
          }
          if (allMatch) out.add(lk);
        }
        return out;
      }
      case 'AND': {
        const l = evalNode(node.left);
        const r = evalNode(node.right);
        const out = new Set();
        for (const lk of l) if (r.has(lk)) out.add(lk);
        return out;
      }
      case 'OR': {
        const l = evalNode(node.left);
        const r = evalNode(node.right);
        const out = new Set(l);
        for (const lk of r) out.add(lk);
        return out;
      }
      default: return allLocos;
    }
  }

  return evalNode(ast);
}
