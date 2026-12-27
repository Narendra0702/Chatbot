import { Component, EventEmitter, HostListener, Input, OnChanges, Output, SimpleChanges, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { AggregateInfo, AggregatePage } from '../../models/chat.models';
import { ResultsService } from '../../services/results.service';
import { ResultsGridComponent } from '../results-grid/results-grid.component';
import { GoogleExportDialogComponent } from '../google-export-dialog/google-export-dialog.component';
import { isClassColumnHeader, locoClassStyle } from '../../shared/loco-class';

/**
 * Aggregated answer (fault frequency / faults per locomotive). Sorted and paged on the server; clicking a row opens
 * the underlying raw Excel rows in the normal results grid directly below.
 */
@Component({
  selector: 'app-aggregate-table', standalone: true, imports: [CommonModule, FormsModule, ResultsGridComponent, GoogleExportDialogComponent],
  templateUrl: './aggregate-table.component.html', styleUrl: './aggregate-table.component.css'
})
export class AggregateTableComponent implements OnChanges {
  @Input({ required: true }) info!: AggregateInfo;
  @Output() locoChange = new EventEmitter<void>();

  data = signal<AggregatePage | null>(null);
  loading = signal(true);
  error = signal<{ message: string; expired: boolean } | null>(null);
  page = signal(1); pageSize = signal(50);
  sort = signal<{ c: number; dir: 'asc' | 'desc' } | null>(null);
  openRow = signal<number | null>(null);
  drill = signal<{ id: string; query: string; label: string; total: number } | null>(null);
  drilling = signal(false);
  googleOpen = signal(false);
  faultModal = signal<{ rid: number; loco: string; locoClass: string; totalFaults: string | number; items: { name: string; count: string }[] } | null>(null);
  /** Largest share on the current page: bars are drawn relative to it so small shares stay readable. */
  maxShare = computed(() => { const d = this.data(); const i = d?.columns.findIndex((c) => c.label === 'Share %') ?? -1; return d && i >= 0 ? Math.max(0, ...d.rows.map((r) => Number(r.v[i]) || 0)) : 0; });
  readonly pageSizes = [25, 50, 100, 250];
  readonly style = locoClassStyle;

  constructor(private api: ResultsService) {}
  ngOnChanges(ch: SimpleChanges): void { if (ch['info']) { this.page.set(1); this.sort.set(null); this.drill.set(null); this.openRow.set(null); this.load(); } }

  load(): void {
    this.loading.set(true); this.error.set(null); const s = this.sort();
    this.api.aggregatePage(this.info.id, { page: this.page(), pageSize: this.pageSize(), sort: s ? s.c : null, dir: s?.dir ?? 'asc' }).subscribe({
      next: (d) => { this.data.set(d); this.page.set(d.page); this.loading.set(false); },
      error: (e: HttpErrorResponse) => { this.loading.set(false); this.error.set({ message: e.error?.error || 'Could not load this table.', expired: e.status === 410 }); }
    });
  }
  go(p: number): void { const d = this.data(); if (!d) return; this.page.set(Math.min(Math.max(1, p), d.totalPages)); this.load(); }
  setSize(v: string): void { this.pageSize.set(Number(v)); this.page.set(1); this.load(); }
  toggleSort(c: number): void { const s = this.sort(); this.sort.set(!s || s.c !== c ? { c, dir: this.info.columns[c].numeric ? 'desc' : 'asc' } : s.dir === 'asc' ? { c, dir: 'desc' } : null); this.page.set(1); this.load(); }
  sortOf(c: number): 'asc' | 'desc' | null { const s = this.sort(); return s && s.c === c ? s.dir : null; }
  open(rid: number): void {
    if (this.drilling()) return; this.drilling.set(true); this.openRow.set(rid);
    this.api.drill(this.info.id, rid).subscribe({
      next: (r) => { const row = this.data()?.rows.find((x) => x.rid === rid); this.drill.set({ id: r.resultSetId, query: r.query, label: row ? String(row.v[0]) : '', total: r.total }); this.drilling.set(false); },
      error: (e: HttpErrorResponse) => { this.drilling.set(false); this.error.set({ message: e.error?.error || 'Could not open these rows.', expired: e.status === 410 }); }
    });
  }
  closeDrill(): void { this.drill.set(null); this.openRow.set(null); }
  excel(): void { const s = this.sort(); const a = document.createElement('a'); a.href = this.api.aggregateExcelUrl(this.info.id, s ? s.c : null, s?.dir ?? 'asc', !!s); a.download = ''; document.body.appendChild(a); a.click(); a.remove(); }
  isNum(c: number): boolean { return !!this.info.columns[c]?.numeric; }
  isClassColumn(c: number): boolean { return isClassColumnHeader(this.info.columns[c]); }
  parseFaults(raw: unknown): { name: string; count: string }[] {
    const s = String(raw ?? '').trim();
    if (!s) return [];
    return s.split(/,\s*(?=[^,()]*\(\d+\))/).map((part) => {
      const m = part.trim().match(/^(.*)\s+\((\d+)\)$/);
      return m ? { name: m[1].trim(), count: m[2] } : { name: part.trim(), count: '' };
    }).filter((x) => x.name);
  }
  faultPreview(raw: unknown): { text: string; hasMore: boolean; total: number } {
    const items = this.parseFaults(raw);
    if (!items.length) return { text: String(raw ?? ''), hasMore: false, total: 0 };
    const head = items.slice(0, 2).map((x) => x.count ? `${x.name} (${x.count})` : x.name).join(', ');
    return { text: head, hasMore: items.length > 2 || String(raw ?? '').length > 90, total: items.length };
  }
  openFaultModal(r: { rid: number; v: (string | number)[] }, rawFaults: unknown, ev: Event): void {
    ev.stopPropagation();
    const d = this.data();
    const clsIdx = d?.columns.findIndex((c) => c.role === 'class') ?? -1;
    const totalIdx = d?.columns.findIndex((c) => c.label === 'Total Faults') ?? -1;
    this.faultModal.set({
      rid: r.rid,
      loco: String(r.v[0] ?? ''),
      locoClass: clsIdx >= 0 ? String(r.v[clsIdx] ?? '') : '',
      totalFaults: totalIdx >= 0 ? r.v[totalIdx] : '',
      items: this.parseFaults(rawFaults)
    });
  }
  closeFaultModal(): void { this.faultModal.set(null); }
  openRawFromModal(): void { const m = this.faultModal(); if (!m) return; this.closeFaultModal(); this.open(m.rid); }
  modeLabel(): string {
    const map: Record<AggregateInfo['mode'], string> = {
      single_loco: 'faults', fleet: 'locomotives', faults: 'faults', classes: 'classes',
      shared_faults: 'shared faults', patterns: 'patterns', zone: 'zones', division: 'divisions',
      shed: 'sheds', location: 'locations', monthly: 'months', repeated_window: 'locomotive-fault pairs',
      zone_mom: 'zones', consecutive_days: 'locomotive-fault pairs', mtbf: 'locomotives',
      before_after: 'periods', multi_zone_locos: 'locomotives', multi_loc_fault: 'locomotive-fault pairs',
      class_outliers: 'locomotives', zone_anomalies: 'faults', serious_faults: 'locomotives',
      duplicate_records: 'duplicate groups', conflicting_locos: 'locomotives',
      missing_columns: 'columns', overall_summary: 'worksheets'
    };
    return map[this.info.mode] ?? 'items';
  }
  @HostListener('document:keydown.escape') onEsc(): void { this.closeFaultModal(); }
  trackRid = (_: number, r: { rid: number }) => r.rid;
}
