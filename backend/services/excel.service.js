import XLSX from 'xlsx';
const normalize = (value) => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
const clean = (value) => value instanceof Date ? value.toISOString() : value == null ? '' : value;
export function parseWorkbook(buffer, filename) {
  let workbook;
  try {
    workbook = filename.toLowerCase().endsWith('.csv')
      ? XLSX.read(buffer.toString('utf8'), { type: 'string', cellDates: true, dense: true })
      : XLSX.read(buffer, { type: 'buffer', cellDates: true, dense: true });
  }
  catch { const error = new Error('The uploaded file is not a readable spreadsheet or CSV file.'); error.status = 400; throw error; }
  const records = [], columnsMap = new Map(), sheetNames = workbook.SheetNames;
  for (const sheetName of sheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: false });
    if (!rows.length) continue;
    const headers = rows[0].map((h, i) => String(h ?? '').trim() || `Column ${i + 1}`);
    for (const header of headers) if (!columnsMap.has(normalize(header))) columnsMap.set(normalize(header), header);
    for (let r = 1; r < rows.length; r++) {
      const values = rows[r];
      if (!values || values.every((v) => String(v ?? '').trim() === '')) continue;
      const record = {};
      headers.forEach((header, i) => { record[header] = clean(values[i]); });
      record._source = { worksheet: sheetName, row: r + 1 };
      records.push(record);
    }
  }
  if (!records.length) { const error = new Error('No data rows were found. Each worksheet must have a header row and at least one data row.'); error.status = 400; throw error; }
  return { filename, sheetNames, columns: [...columnsMap.values()], records };
}
export { normalize };
