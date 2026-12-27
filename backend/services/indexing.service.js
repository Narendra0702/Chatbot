import crypto from 'node:crypto';
import { normalize } from './excel.service.js';
import { detectRoles, roleByIndex } from './schema.service.js';

/** Legacy helper (kept for compatibility): eager per-column value index over a single dataset. */
export function buildIndexes(dataset) {
  const indexes = new Map();
  for (const column of dataset.columns) {
    const values = new Map();
    dataset.records.forEach((record, index) => {
      const key = normalize(record[column]);
      if (!key) return;
      if (!values.has(key)) values.set(key, []);
      values.get(key).push(index);
    });
    indexes.set(column, values);
  }
  return indexes;
}

const hash8 = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 10);

/**
 * In-memory store for ANY number of workbooks.
 *
 *   files[]    one entry per uploaded workbook (id, name, content hash, sheets)
 *   sheets[]   one entry per worksheet with its own exact column registry (index, Excel letter, header text, role)
 *   records[]  every data row of every sheet, appended in sheet order; a sheet owns the contiguous range
 *              [start, start + count). A row's position in this array is its stable id inside result sets.
 *
 * Appending a file never moves existing rows, so existing result sets stay valid; only removing a file shifts
 * positions and therefore bumps version(). Records are label-keyed objects exactly as produced by parseWorkbook; the
 * store never copies or mutates them (source file / sheet come from the parallel recSheet[] array).
 */
export function createDatasetStore() {
  let files = [], sheets = [], records = [], recSheet = [];
  let version = 0, revision = 0, nextFileId = 1, view = null, ids = null;
  const indexCache = new Map();

  const touch = (shifted) => { revision++; if (shifted) version++; view = null; ids = null; indexCache.clear(); };
  const uniqueName = (name) => {
    const taken = new Set(files.map((f) => f.name.toLowerCase()));
    if (!taken.has(String(name).toLowerCase())) return name;
    const dot = name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let n = 2; while (taken.has(`${base} (${n})${ext}`.toLowerCase())) n++;
    return `${base} (${n})${ext}`;
  };
  const labelsOf = (sheet) => sheet.columns.map((c) => c.label);

  function buildView() {
    const groups = new Map();
    for (const sheet of sheets) {
      let g = groups.get(sheet.schemaKey);
      if (!g) { g = { key: sheet.schemaKey, sheets: [] }; groups.set(sheet.schemaKey, g); }
      g.sheets.push(sheet);
    }
    const out = [];
    for (const g of groups.values()) {
      const first = g.sheets[0], multi = g.sheets.length > 1, names = [...new Set(g.sheets.map((s) => s.name))];
      const byRole = roleByIndex(first.roles);
      // Grid/export columns are only the literal source headers. File/sheet provenance remains in sheet metadata.
      const columns = first.columns.map((c) => ({ index: c.index, label: c.label, letter: c.letter, blank: c.blank, role: byRole.get(c.index) || null }));
      out.push({ key: g.key, name: names.length === 1 ? names[0] : names.length === 2 ? names.join(' + ') : `${names[0]} + ${names.length - 1} more`, sheets: g.sheets, columns, baseColumns: first.columns.length, multi, roles: first.roles, headerRow: first.headerRow, fileIds: [...new Set(g.sheets.map((s) => s.fileId))] });
    }
    const union = new Map();
    for (const s of sheets) for (const c of s.columns) { const k = `${c.label.length}:${c.label}`; if (!union.has(k)) union.set(k, c.label); }
    return {
      filename: files.length === 1 ? files[0].name : files.length ? `${files.length} files` : undefined,
      files, fileCount: files.length, sheets, groups: out, sheetNames: sheets.map((s) => s.name), columns: [...union.values()], records,
      sheetOf: (i) => sheets[recSheet[i]], sheetByKey: (key) => sheets.find((s) => s.key === key) || null
    };
  }

  const publicSheet = (s) => { const by = roleByIndex(s.roles); return { key: s.key, name: s.name, headerRow: s.headerRow, rowCount: s.count, columns: s.columns.map((c) => ({ index: c.index, letter: c.letter, label: c.label, blank: c.blank, role: by.get(c.index) || null })) }; };

  return {
    /** Append one parsed workbook. Existing files are untouched. meta: { hash, size }. */
    add(parsed, meta = {}) {
      const id = `f${nextFileId++}`, file = { id, name: uniqueName(parsed.filename), hash: meta.hash || null, size: meta.size || 0, addedAt: new Date().toISOString(), recordCount: parsed.records.length, sheetKeys: [] };
      let cursor = 0;
      for (const ps of parsed.sheets) {
        const part = parsed.records.slice(cursor, cursor + ps.rowCount); cursor += ps.rowCount;
        const sheet = { key: `${id}:${ps.name}`, fileId: id, file: file.name, name: ps.name, headerRow: ps.headerRow, columns: ps.columns, rowCount: ps.rowCount, start: records.length, count: part.length, ordinal: sheets.length, _c: { keys: new Map(), stems: new Map() } };
        sheet.roles = detectRoles(sheet.columns, part.slice(0, 200));
        sheet.schemaKey = `sg-${hash8(JSON.stringify(labelsOf(sheet)))}`;
        for (const r of part) { records.push(r); recSheet.push(sheet.ordinal); }
        sheets.push(sheet); file.sheetKeys.push(sheet.key);
      }
      files.push(file); touch(false);
      return { id, name: file.name, recordCount: file.recordCount, sheetCount: file.sheetKeys.length };
    },
    /** Remove one workbook. Row positions shift, so cached result sets expire. */
    remove(fileId) {
      if (!files.some((f) => f.id === fileId)) return false;
      const keep = sheets.filter((s) => s.fileId !== fileId), next = [], nextSheet = [];
      keep.forEach((s, i) => { const from = s.start; s.start = next.length; s.ordinal = i; for (let k = 0; k < s.count; k++) { next.push(records[from + k]); nextSheet.push(i); } });
      files = files.filter((f) => f.id !== fileId); sheets = keep; records = next; recSheet = nextSheet;
      touch(true); return true;
    },
    /** Legacy single-dataset behaviour: drop everything, then add. */
    replace(parsed, meta) { this.clear(); return this.add(parsed, meta); },
    clear() { files = []; sheets = []; records = []; recSheet = []; touch(true); },
    hasHash(hash) { return files.find((f) => f.hash && f.hash === hash) || null; },
    get() { if (!files.length) return null; return view || (view = buildView()); },
    /** Lazy exact-value index (normalized value -> record positions) for one column; built on first use only. */
    index(column) {
      const dataset = this.get(); if (!dataset || !dataset.columns.includes(column)) return null;
      if (!indexCache.has(column)) {
        const values = new Map();
        for (let i = 0; i < records.length; i++) { const key = normalize(records[i][column]); if (!key) continue; const list = values.get(key); if (list) list.push(i); else values.set(key, [i]); }
        indexCache.set(column, values);
      }
      return indexCache.get(column);
    },
    /** Position of a record object in dataset.records (stable id used by result sets). */
    idOf(record) { if (!ids) ids = new Map(records.map((r, i) => [r, i])); return ids.get(record) ?? -1; },
    /** Changes only when row positions shift (file removed / cleared): cached result sets are invalidated by it. */
    version() { return version; },
    /** Changes on every mutation, including appends: used to drop derived caches. */
    revision() { return revision; },
    status() {
      const d = this.get();
      if (!d) return { loaded: false, recordCount: 0, worksheetCount: 0, worksheets: [], columns: [], fileCount: 0, files: [], sheets: [] };
      return {
        loaded: true, filename: d.filename, recordCount: records.length, worksheetCount: sheets.length, worksheets: d.sheetNames, columns: d.columns, fileCount: files.length,
        sheets: sheets.map((s) => ({ name: s.name, headerRow: s.headerRow, rowCount: s.count, columns: labelsOf(s) })),
        files: files.map((f) => ({ id: f.id, name: f.name, size: f.size, addedAt: f.addedAt, recordCount: f.recordCount, sheetCount: f.sheetKeys.length, sheets: sheets.filter((s) => s.fileId === f.id).map(publicSheet) }))
      };
    }
  };
}
