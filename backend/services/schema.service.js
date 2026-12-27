import { norm, words } from './text.service.js';
import { parseCellDate } from './date.service.js';

/**
 * Column ROLE detection. Nothing here depends on a fixed header string: roles are inferred from generic header
 * vocabulary (loco/engine, no/number/id, class/type/model, location/station, zone, shed/depot, fault/description,
 * code, ...) and, for locomotive class, from the shape of the values (WAP-7, WAG9, WDM-3A ...).
 * A schema that uses none of these words simply gets no roles; plain searching still works on every column.
 *
 * roles = { locoId, class, location, zone, division, shed, faultText, faultCode }  -> column index (or undefined)
 */
export const ROLE_NAMES = ['locoId', 'class', 'location', 'shed', 'zone', 'division', 'faultCode', 'faultText', 'date'];
export const CLASS_VALUE_RE = /^[A-Z]{2,4}[\s-]?\d{1,2}[A-Z]{0,2}$/i;

const LOCO = ['loco', 'locos', 'locomotive', 'locomotives', 'engine', 'engines'];

function score(role, label) {
  const raw = norm(label), t = words(label), has = (...ws) => ws.some((w) => t.includes(w));
  const loco = has(...LOCO), numberish = has('no', 'nos', 'num', 'number', 'id') || raw.includes('#');
  switch (role) {
    case 'locoId':
      if (has('class', 'type', 'model', 'series', 'shed', 'zone', 'location', 'status', 'code', 'fault')) return 0;
      if (loco && numberish) return 10;
      if (t.length === 1 && loco) return 8;
      if (has('asset', 'unit', 'vehicle') && numberish) return 5;
      return 0;
    case 'class':
      if (has('report', 'fault', 'event', 'alarm', 'status', 'failure', 'record')) return 0;
      if (loco && has('class', 'type', 'model', 'series')) return 10;
      if (t.length <= 2 && has('class')) return 9;
      if (has('class', 'model', 'series')) return 6;
      if (t.length === 1 && has('type')) return 5;
      return 0;
    case 'location': return has('location', 'station', 'stn', 'place', 'site') ? 10 : 0;
    case 'zone': return has('zone') ? 10 : has('railway') ? 4 : 0;
    case 'division': return has('division', 'div') ? 10 : 0;
    case 'shed': return has('shed', 'depot', 'workshop') ? 10 : 0;
    case 'faultCode':
      if (has('fault', 'alarm', 'error', 'defect') && has('code', 'id')) return 10;
      if (t.length === 1 && has('code')) return 6;
      return has('code') ? 4 : 0;
    case 'faultText':
      if (has('code', 'id', 'no', 'count', 'date', 'time', 'number')) return 0;
      if (has('fault', 'defect', 'failure', 'alarm', 'error') && has('desc', 'description', 'name', 'text', 'message', 'detail', 'details', 'type')) return 10;
      if (has('desc', 'description')) return 8;
      if (has('fault', 'defect', 'failure', 'problem', 'issue', 'alarm', 'error', 'remark', 'remarks')) return 5;
      return 0;
    case 'date':
      if (has('code', 'id', 'no', 'number', 'count')) return 0;
      if (has('date', 'datetime', 'timestamp', 'time')) return 10;
      if (has('reported', 'occurred', 'created')) return 6;
      return 0;
    default: return 0;
  }
}

/** @param columns [{index,label}]  @param sample records used only to recognise class-shaped values when no header says "class" */
export function detectRoles(columns, sample = []) {
  const roles = {}, taken = new Set();
  for (const role of ROLE_NAMES) {
    let best = -1, bestScore = 0;
    for (const c of columns) { if (taken.has(c.index)) continue; const s = score(role, c.label); if (s > bestScore) { best = c.index; bestScore = s; } }
    if (best >= 0) { roles[role] = best; taken.add(best); }
  }
  if (roles.class === undefined && sample.length) {
    for (const c of columns) {
      if (taken.has(c.index)) continue;
      const vals = sample.map((r) => String(r[c.key || c.label] ?? '').trim()).filter(Boolean);
      if (vals.length >= 1 && vals.filter((v) => CLASS_VALUE_RE.test(v)).length / vals.length >= 0.8 && new Set(vals).size <= Math.max(30, vals.length / 4)) { roles.class = c.index; taken.add(c.index); break; }
    }
  }
  if (roles.date === undefined && sample.length) {
    for (const c of columns) {
      if (taken.has(c.index)) continue;
      const vals = sample.map((r) => r[c.key || c.label]).filter((v) => v !== '' && v != null);
      if (vals.length >= 1 && vals.filter((v) => parseCellDate(v) !== null).length / vals.length >= 0.8) { roles.date = c.index; taken.add(c.index); break; }
    }
  }
  return roles;
}

/** index -> role name (for tagging columns sent to the browser) */
export function roleByIndex(roles) { const out = new Map(); for (const [role, idx] of Object.entries(roles)) out.set(idx, role); return out; }
