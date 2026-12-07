import XLSX from 'xlsx';
import fs from 'node:fs';
import path from 'node:path';
const rows = [['Locomotive Number','UID','Type','Railway Zone','Division','Current Status','Location'], ...Array.from({length:250}, (_,i) => [String(12000+i),`UID-${String(i+1).padStart(5,'0')}`,i%2?'WAP7':'WAG9',i%3?'Northern Railway':'Western Railway',i%2?'Delhi':'Jaipur',i%5?'Active':'Under maintenance',i%2?'Delhi Shed':'Jaipur Yard'])];
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Fictional Fleet');
const out = path.resolve('sample-data/fictional-locomotives.xlsx'); fs.mkdirSync(path.dirname(out),{recursive:true}); XLSX.writeFile(wb,out); console.log(`Created fictional workbook: ${out}`);
