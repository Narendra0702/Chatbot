/**
 * Date parsing helpers for workbook cells and natural-language date queries.
 */

const MONTHS = new Map([
  ['january', 0], ['jan', 0], ['february', 1], ['feb', 1], ['march', 2], ['mar', 2],
  ['april', 3], ['apr', 3], ['may', 4], ['june', 5], ['jun', 5],
  ['july', 6], ['jul', 6], ['august', 7], ['aug', 7], ['september', 8], ['sep', 8], ['sept', 8],
  ['october', 9], ['oct', 9], ['november', 10], ['nov', 10], ['december', 11], ['dec', 11]
]);

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function monthIndexOf(token) {
  const idx = MONTHS.get(String(token ?? '').toLowerCase());
  return idx === undefined ? null : idx;
}

export function monthName(idx) {
  return MONTH_NAMES[idx] ?? '';
}

function makeUtcDate(y, m, d, hh = 0, mm = 0, ss = 0) {
  if (y < 1900 || y > 2100 || m < 0 || m > 11 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m, d, hh, mm, ss));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m || dt.getUTCDate() !== d) return null;
  return dt;
}

export function parseCellDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number' && value > 25000 && value < 75000) {
    return new Date(Math.round((value - 25569) * 86400000));
  }
  const s = String(value ?? '').trim();
  if (!s || s.length < 6) return null;

  // ISO: 2026-11-23 or 2026-11-23T14:30:00Z or 2026/11/23
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return makeUtcDate(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));

  // DD/MM/YYYY or DD-MM-YYYY (default DD/MM unless middle > 12)
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    let day = a, mon = b;
    if (b > 12 && a <= 12) { mon = a; day = b; }
    return makeUtcDate(y, mon - 1, day, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }

  // DD-MMM-YYYY or DD MMM YYYY
  m = s.match(/^(\d{1,2})[\s-]+([a-zA-Z]{3,9})[\s,-]+(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const mon = monthIndexOf(m[2]);
    if (mon === null) return null;
    let y = +m[3];
    if (y < 100) y += 2000;
    return makeUtcDate(y, mon, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }

  return null;
}

export function extractDateFromQuestion(text) {
  const s = String(text ?? '');
  let m = s.match(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (m) return makeUtcDate(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    let day = a, mon = b;
    if (b > 12 && a <= 12) { mon = a; day = b; }
    return makeUtcDate(y, mon - 1, day);
  }
  m = s.match(/\b(\d{1,2})[\s-]+([a-zA-Z]{3,9})[\s,-]+(\d{4})\b/);
  if (m) {
    const mon = monthIndexOf(m[2]);
    if (mon !== null) return makeUtcDate(+m[3], mon, +m[1]);
  }
  m = s.match(/\b([a-zA-Z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (m) {
    const mon = monthIndexOf(m[1]);
    if (mon !== null) return makeUtcDate(+m[3], mon, +m[2]);
  }
  return null;
}

export const monthKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
export const monthDisplay = (d) => `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
export const dayIndex = (d) => Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 86400000);
export const dayString = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
