import XLSX from 'xlsx';
// Fixture modelled on the user's file: banner rows above the header, sheet called "SHEET", 12,000 faults, loco 17540 has 827.
export function buildFixture({ rows = 12000, target = '17540', targetCount = 827 } = {}) {
  const header = ['Date','Report Type','Loco No.','Zone','Shed','Loco Class','Fault Code','Fault Description','Location'];
  const data = [['Report: Date and time','Fault Data'], [], header];
  for (let i = 0; i < rows; i++) {
    const loco = i < targetCount ? target : String(10000 + (i * 7919) % 9000 + (String(10000 + (i * 7919) % 9000) === target ? 1 : 0));
    data.push([`2026-0${1 + i % 9}-1${i % 9}`, i % 2 ? 'Failure' : 'Advisory', loco, ['NFR','NGC','WR','SR'][i % 4], `Shed-${i % 13}`, i % 3 ? 'WAG-9' : 'WAP-7', `F${1000 + i % 400}`, `Fault ${i}: ` + 'traction motor overheating and flashover observed near the pantograph, '.repeat(1 + (i % 5)), `Stn ${i % 40}`]);
    if (i === 3000) data.push([]);                  // blank row in the middle: row numbers must still be exact
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), 'SHEET');
  const second = [['Fleet roster'], ['Loco', '', 'Status', 'Status', 'Owner'], ['17540', 'x', 'Active', 'Ok', 'NR'], ['20001', '', 'Idle', 'Ok', 'WR']];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(second), 'Roster');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
