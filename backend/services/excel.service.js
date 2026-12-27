import XLSX from 'xlsx';
const normalize = (value) => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
const clean = (value) => value instanceof Date ? value.toISOString() : value == null ? '' : value;
const text = (value) => String(value ?? '').trim();
const isNumeric = (s) => /^[-+]?(\d[\d,]*\.?\d*|\.\d+)(e[-+]?\d+)?%?$/i.test(s);
const HEADER_SCAN_ROWS = 60;

const filledCount = (row) => { let n = 0; for (const v of row) if (text(v) !== '') n++; return n; };
const median = (values) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

/**
 * Find the worksheet's real header row.
 *
 * A candidate row is judged against the typical width of the DATA rows underneath it (not against the widest row of
 * the sheet), so a header that has some blank cells is still recognised, while title/metadata banners above the table
 * (one or two filled cells over a 9-column table) are rejected. A header must be mostly text, mostly distinct names,
 * and must have at least one non-empty row below it. Returns the row index or -1 when the sheet has no recognisable
 * header (all rows are then data; only this no-header case receives Excel-letter fallback labels).
 */
export function detectHeaderRow(rows, merges = [], range = { s: { r: 0, c: 0 } }) {
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  // Count the width of a horizontal merged header for detection only; never copy its label into covered cells.
  const counts = rows.slice(0, limit + 12).map((row, i) => {
    let count = filledCount(row);
    const absRow = range.s.r + i;
    for (const m of merges || []) {
      if (m.s.r === absRow && m.e.r === absRow && text(row[m.s.c - range.s.c]) !== '') count += m.e.c - m.s.c;
    }
    return count;
  });
  const widthBelow = (i) => { const below = []; for (let j = i + 1; j < counts.length && below.length < 12; j++) if (counts[j]) below.push(counts[j]); return below; };
  for (const minTextual of [0.7, 0.5]) {          // second, more tolerant pass only if the strict one finds nothing
    for (let i = 0; i < limit; i++) {
      if (!counts[i]) continue;
      const below = widthBelow(i);
      if (!below.length) continue;                 // a header needs data under it
      const typical = Math.max(1, median(below));
      const need = Math.max(typical >= 2 ? 2 : 1, Math.ceil(typical * 0.5));
      if (counts[i] < need) continue;              // banner / metadata row
      const cells = rows[i].map(text).filter(Boolean);
      if (cells.filter((c) => !isNumeric(c)).length / counts[i] < minTextual) continue;   // looks like a data row
      // Duplicate header names are valid and must not be renamed or rejected.
      return i;
    }
  }
  return -1;
}

/** Return header cells exactly as stored. Merged cells remain blank except for the real top-left cell. */
function headerCells(rows, headerIndex) {
  if (headerIndex < 0) return [];
  return rows[headerIndex].map((value) => value == null ? '' : String(value));
}

function buildColumns(cells, width, startCol, hasHeader) {
  const columns = [];
  for (let i = 0; i < width; i++) {
    const original = hasHeader ? (cells[i] == null ? '' : String(cells[i])) : '';
    const letter = XLSX.utils.encode_col(startCol + i);
    const label = hasHeader ? original : `Column ${letter}`;
    columns.push({ index: i, key: `__datapilot_col_${i}`, label, letter, blank: hasHeader && original === '' });
  }
  return columns;
}

export function parseWorkbook(buffer, filename) {
  let workbook;
  try {
    workbook = filename.toLowerCase().endsWith('.csv')
      ? XLSX.read(buffer.toString('utf8'), { type: 'string', cellDates: true, dense: true })
      : XLSX.read(buffer, { type: 'buffer', cellDates: true, dense: true });
  }
  catch { const error = new Error('The uploaded file is not a readable spreadsheet or CSV file.'); error.status = 400; throw error; }
  const records = [], columnsMap = new Map(), sheetNames = workbook.SheetNames, sheets = [];
  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;
    const range = XLSX.utils.decode_range(sheet['!ref']);
    // blankrows kept so that array index + range start == the true worksheet row
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: true });
    const headerIndex = detectHeaderRow(rows, sheet['!merges'], range);
    const firstData = headerIndex + 1; // headerIndex === -1 -> 0
    let width = 0;
    for (let r = Math.max(headerIndex, 0); r < rows.length; r++) {
      const row = rows[r];
      for (let c = row.length - 1; c >= width; c--) if (text(row[c]) !== '') { width = c + 1; break; }
    }
    if (!width) continue;
    const columns = buildColumns(headerCells(rows, headerIndex), width, range.s.c, headerIndex >= 0);
    for (const column of columns) { const identity = `${column.label.length}:${column.label}`; if (!columnsMap.has(identity)) columnsMap.set(identity, column.label); }
    let rowCount = 0;
    for (let r = firstData; r < rows.length; r++) {
      const values = rows[r];
      if (!values || values.every((v) => text(v) === '')) continue;
      const record = {};
      for (const column of columns) { const value = clean(values[column.index]); record[column.key] = value; if (column.label !== '' && !Object.prototype.hasOwnProperty.call(record, column.label)) record[column.label] = value; }
      record._source = { worksheet: sheetName, row: range.s.r + r + 1 };
      records.push(record);
      rowCount++;
    }
    if (rowCount) sheets.push({ name: sheetName, headerRow: headerIndex >= 0 ? range.s.r + headerIndex + 1 : null, columns, rowCount });
  }
  if (!records.length) { const error = new Error('No data rows were found. Each worksheet must have a header row and at least one data row.'); error.status = 400; throw error; }
  return { filename, sheetNames, sheets, columns: [...columnsMap.values()], records };
}
export { normalize };
