export interface SheetInfo { name: string; headerRow: number | null; rowCount: number; columns: string[]; }
export interface FileColumn { index: number; letter: string; label: string; blank: boolean; role: string | null; }
export interface FileSheet { key: string; name: string; headerRow: number | null; rowCount: number; columns: FileColumn[]; }
export interface FileInfo { id: string; name: string; size: number; addedAt: string; recordCount: number; sheetCount: number; sheets: FileSheet[]; }
export interface UploadOutcome { added?: { id: string; name: string; recordCount: number; sheetCount: number }[]; skipped?: { name: string; reason: string }[]; failed?: { name: string; error: string }[]; }
export interface DatasetStatus { loaded: boolean; filename?: string; recordCount: number; worksheetCount: number; worksheets: string[]; columns: string[]; sheets?: SheetInfo[]; fileCount?: number; files?: FileInfo[]; }
export interface ChatScope { fileIds?: string[]; sheetKeys?: string[]; }
export interface RecordRow { [key: string]: unknown; _source?: { worksheet: string; row: number }; }
export interface Interpreted { filters: { label: string; value: string; role: string | null; fromContext?: boolean }[]; terms: { text: string; semantic: string[] | null }[]; ignored: string[]; unknown: string[]; }
export interface LocoContext { value: string; class?: string; label?: string; }
export interface ChatContext { loco: LocoContext | null; }
export interface AggColumn { label: string; role?: string; numeric?: boolean; }
export interface AggregateInfo { id: string; mode: 'single_loco' | 'fleet' | 'faults' | 'classes' | 'shared_faults' | 'patterns' | 'zone' | 'division' | 'shed' | 'location' | 'monthly' | 'repeated_window' | 'zone_mom' | 'consecutive_days' | 'mtbf' | 'before_after' | 'multi_zone_locos' | 'multi_loc_fault' | 'class_outliers' | 'zone_anomalies' | 'serious_faults' | 'duplicate_records' | 'conflicting_locos' | 'missing_columns' | 'overall_summary'; title: string; subtitle: string; groupBy: string; totalGroups: number; totalRecords: number; columns: AggColumn[]; loco: LocoContext | null; }
export interface AggregateRow { rid: number; v: (string | number)[]; count: number; }
export interface AggregatePage extends AggregateInfo { page: number; pageSize: number; totalPages: number; total: number; from: number; to: number; rows: AggregateRow[]; sort: number | null; dir: 'asc' | 'desc'; }
export interface ChatResponse { answer: string; records: RecordRow[]; total: number; intent: string; requestedColumn?: string | null; hasMore?: boolean; resultSetId?: string; highlightTerms?: string[]; interpreted?: Interpreted; aggregate?: AggregateInfo; context?: ChatContext; detail?: string; scopeSheets?: number; totalSheets?: number; }
export interface ChatMessage { role: 'user' | 'assistant'; content: string; records?: RecordRow[]; total?: number; resultSetId?: string; query?: string; interpreted?: Interpreted; aggregate?: AggregateInfo; detail?: string; scopeNote?: string; }

/* ---- results grid ---- */
export interface GridColumn { index: number; label: string; letter: string; blank: boolean; role?: string | null; meta?: boolean; }
export interface GridRow { id: number; r: number; v: unknown[]; }
export interface GridSheetSummary { key: string; name: string; count: number; columnCount: number; headerRow: number | null; multi?: boolean; files?: string[]; }
export type PageSize = number | 'all';
export interface GridPage {
  id: string; query: string; highlightTerms: string[]; total: number; sheets: GridSheetSummary[];
  sheet: { key: string; name: string; headerRow: number | null; matchCount: number; columns: GridColumn[]; multi?: boolean; files?: string[] };
  filteredTotal: number; page: number; pageSize: PageSize; totalPages: number; from: number; to: number; rows: GridRow[];
}
export type FilterOp = 'contains' | 'notContains' | 'equals' | 'notEquals' | 'startsWith' | 'endsWith' | 'empty' | 'notEmpty' | 'gt' | 'gte' | 'lt' | 'lte';
export interface GridFilter { c: number; op: FilterOp; value: string; }
export interface GridQuery { sheet?: string | null; page: number; pageSize: PageSize; sort: number | null; dir: 'asc' | 'desc'; q: string; filters: GridFilter[]; }

/* ---- Google Sheets ---- */
export interface GoogleStatus { configured: boolean; connected: boolean; email: string | null; }
export interface GoogleExportResult { spreadsheetId: string; url: string; sheets: { title: string; rows: number; columns: number }[]; totalRows: number; expectedRows: number; verified: boolean; truncatedCells: number; warnings: string[]; }
