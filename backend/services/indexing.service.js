import { normalize } from './excel.service.js';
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
export function createDatasetStore() {
  let dataset = null, indexes = null;
  return {
    replace(next) { dataset = next; indexes = buildIndexes(next); },
    clear() { dataset = null; indexes = null; },
    get() { return dataset; },
    index(column) { return indexes?.get(column) || null; },
    status() { return dataset ? { loaded: true, filename: dataset.filename, recordCount: dataset.records.length, worksheetCount: dataset.sheetNames.length, worksheets: dataset.sheetNames, columns: dataset.columns } : { loaded: false, recordCount: 0, worksheetCount: 0, worksheets: [], columns: [] }; }
  };
}
