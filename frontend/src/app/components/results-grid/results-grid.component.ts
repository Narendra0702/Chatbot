import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, Input, OnDestroy, OnInit, ViewChild, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, Subscription, debounceTime, distinctUntilChanged } from 'rxjs';
import { FilterOp, GoogleExportResult, GoogleStatus, GridFilter, GridPage, GridQuery, GridRow, PageSize } from '../../models/chat.models';
import { ResultsService } from '../../services/results.service';
import { BadgeStyle, isClassColumnHeader, locoClassStyle } from '../../shared/loco-class';

interface Segment { t: string; hit: boolean; }
interface CellView { text: string; segs: Segment[] | null; num: boolean; badge: BadgeStyle | null; }
interface RowView { row: GridRow; i: number; top: number; alt: boolean; cells: CellView[]; selected: boolean; }
interface Picked { sheet: string; labels: string[]; row: GridRow; }

const OPS: { v: FilterOp; label: string; noValue?: boolean }[] = [
  { v: 'contains', label: 'Contains' }, { v: 'notContains', label: 'Does not contain' }, { v: 'equals', label: 'Is exactly' }, { v: 'notEquals', label: 'Is not' },
  { v: 'startsWith', label: 'Starts with' }, { v: 'endsWith', label: 'Ends with' }, { v: 'gt', label: 'Greater than' }, { v: 'gte', label: 'At least' },
  { v: 'lt', label: 'Less than' }, { v: 'lte', label: 'At most' }, { v: 'empty', label: 'Is blank', noValue: true }, { v: 'notEmpty', label: 'Is not blank', noValue: true }
];
const SEL_W = 84, HEAD_H = 38, BUFFER = 8;

@Component({
  selector: 'app-results-grid', standalone: true, imports: [CommonModule, FormsModule],
  templateUrl: './results-grid.component.html', styleUrl: './results-grid.component.css', changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResultsGridComponent implements OnInit, OnDestroy {
  @Input({ required: true }) resultSetId!: string;
  @Input() query = '';

  private readonly api = inject(ResultsService);
  private readonly destroyRef = inject(DestroyRef);
  private sub?: Subscription; private seq = 0; private toastTimer?: ReturnType<typeof setTimeout>; private resizeObs?: ResizeObserver; private anchor: number | null = null;
  private readonly widthCache = new Map<string, number[]>();
  private readonly search$ = new Subject<string>();

  readonly ops = OPS; readonly selW = SEL_W; readonly headH = HEAD_H;
  readonly pageSizes: PageSize[] = [25, 50, 100, 250, 'all'];

  data = signal<GridPage | null>(null);
  loading = signal(true);
  error = signal<{ message: string; expired: boolean } | null>(null);
  sheet = signal<string | null>(null); pageNo = signal(1); pageSize = signal<PageSize>(100);
  sort = signal<{ c: number; dir: 'asc' | 'desc' } | null>(null);
  filters = signal<GridFilter[]>([]); rq = signal(''); rqText = '';
  wrap = signal(true);
  widths = signal<number[]>([]);
  scrollTop = signal(0); viewH = signal(520);
  picked = signal<Map<number, Picked>>(new Map());
  cell = signal<{ id: number; c: number } | null>(null);
  toast = signal('');
  pop = signal<{ c: number; op: FilterOp; value: string; x: number; y: number } | null>(null);
  exportMenu = signal<'excel' | 'google' | null>(null);
  exportScope = signal<'all' | 'view'>('all'); exportTitle = '';
  google = signal<GoogleStatus | null>(null);
  gState = signal<'idle' | 'connecting' | 'exporting' | 'done' | 'error'>('idle');
  gResult = signal<GoogleExportResult | null>(null); gError = signal<{ message: string; partialUrl?: string } | null>(null);

  rowH = computed(() => (this.wrap() ? 56 : 32));
  columns = computed(() => this.data()?.sheet.columns ?? []);
  totalWidth = computed(() => SEL_W + this.widths().reduce((a, b) => a + b, 0));
  rows = computed(() => this.data()?.rows ?? []);
  bodyHeight = computed(() => this.rows().length * this.rowH());
  terms = computed(() => {
    const t = [...(this.data()?.highlightTerms ?? []), ...this.rq().split(/\s+/)].map((x) => x.trim()).filter((x) => x.length >= 1);
    return [...new Set(t.map((x) => x.toLowerCase()))].sort((a, b) => b.length - a.length);
  });
  hasView = computed(() => this.filters().length > 0 || !!this.rq() || this.sort() !== null);
  visible = computed<RowView[]>(() => {
    const h = this.rowH(), all = this.rows(), n = all.length, picked = this.picked();
    const s = Math.max(0, Math.floor(this.scrollTop() / h) - BUFFER), e = Math.min(n, Math.ceil((this.scrollTop() + this.viewH()) / h) + BUFFER);
    const re = this.termRegex(), out: RowView[] = [];
    for (let i = s; i < e; i++) { const row = all[i]; out.push({ row, i, top: i * h, alt: i % 2 === 1, selected: picked.has(row.id), cells: this.columns().map((c) => this.cellView(row.v[c.index], re, this.isClassColumn(c))) }); }
    return out;
  });
  allOnPage = computed(() => { const r = this.rows(); return r.length > 0 && r.every((x) => this.picked().has(x.id)); });
  someOnPage = computed(() => this.rows().some((x) => this.picked().has(x.id)));
  selectedCell = computed(() => { const c = this.cell(), d = this.data(); if (!c || !d) return null; const row = d.rows.find((r) => r.id === c.id); const col = d.sheet.columns[c.c]; return row && col ? { row, col, value: String(row.v[c.c] ?? '') } : null; });
  showPager = computed(() => (this.data()?.filteredTotal ?? 0) > 0);
  activeFilterChips = computed(() => this.filters().map((f, i) => ({ i, label: this.columns()[f.c]?.label ?? `Column ${f.c + 1}`, op: OPS.find((o) => o.v === f.op)?.label.toLowerCase() ?? f.op, value: f.value, noValue: !!OPS.find((o) => o.v === f.op)?.noValue })));

  @ViewChild('vp') set vpRef(el: ElementRef<HTMLElement> | undefined) {
    this.resizeObs?.disconnect();
    if (el && typeof ResizeObserver !== 'undefined') { this.resizeObs = new ResizeObserver(() => this.viewH.set(el.nativeElement.clientHeight || 520)); this.resizeObs.observe(el.nativeElement); }
    this.vp = el;
  }
  vp?: ElementRef<HTMLElement>;

  ngOnInit(): void {
    this.search$.pipe(debounceTime(250), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef)).subscribe((t) => { this.rq.set(t.trim()); this.pageNo.set(1); this.load(); });
    this.api.googleStatus().subscribe({ next: (s) => this.google.set(s), error: () => this.google.set({ configured: false, connected: false, email: null }) });
    this.load();
  }
  ngOnDestroy(): void { this.sub?.unsubscribe(); this.resizeObs?.disconnect(); clearTimeout(this.toastTimer); }

  // ------------------------------------------------------------------ loading
  query$(over: Partial<GridQuery> = {}): GridQuery { const s = this.sort(); return { sheet: this.sheet(), page: this.pageNo(), pageSize: this.pageSize(), sort: s ? s.c : null, dir: s?.dir ?? 'asc', q: this.rq(), filters: this.filters(), ...over }; }
  load(): void {
    this.sub?.unsubscribe(); const my = ++this.seq; this.loading.set(true); this.error.set(null);
    this.sub = this.api.page(this.resultSetId, this.query$()).subscribe({
      next: (d) => {
        if (my !== this.seq) return;
        const firstForSheet = !this.widthCache.has(d.sheet.key);
        if (firstForSheet) this.widthCache.set(d.sheet.key, this.initialWidths(d));
        this.widths.set(this.widthCache.get(d.sheet.key)!);
        this.sheet.set(d.sheet.key); this.pageNo.set(d.page); this.data.set(d); this.loading.set(false);
        this.scrollTop.set(0); if (this.vp) this.vp.nativeElement.scrollTop = 0;
      },
      error: (e: HttpErrorResponse) => { if (my !== this.seq) return; this.loading.set(false); this.error.set({ message: e.error?.error || 'Could not load these results. Check that the backend is running.', expired: e.status === 410 }); }
    });
  }
  private initialWidths(d: GridPage): number[] {
    return d.sheet.columns.map((col) => {
      let max = 0; for (const r of d.rows.slice(0, 80)) max = Math.max(max, String(r.v[col.index] ?? '').length);
      const head = col.label.length * 7.6 + 64;
      return max > 80 ? Math.max(head, 380) : Math.round(Math.min(300, Math.max(96, head, max * 7.4 + 28)));
    });
  }

  // ------------------------------------------------------------------ navigation / paging
  go(p: number): void { const d = this.data(); if (!d) return; const next = Math.min(Math.max(1, p), d.totalPages); if (next === d.page && !this.error()) return; this.pageNo.set(next); this.load(); }
  onPageInput(ev: Event): void { const v = Number.parseInt((ev.target as HTMLInputElement).value, 10); if (Number.isFinite(v)) this.go(v); else (ev.target as HTMLInputElement).value = String(this.pageNo()); }
  setPageSize(v: string): void { this.pageSize.set(v === 'all' ? 'all' : Number(v)); this.pageNo.set(1); this.load(); }
  switchSheet(name: string): void { if (name === this.sheet()) return; this.sheet.set(name); this.sort.set(null); this.filters.set([]); this.rq.set(''); this.rqText = ''; this.pageNo.set(1); this.pop.set(null); this.cell.set(null); this.load(); }
  onSearch(t: string): void { this.rqText = t; this.search$.next(t); }
  clearSearch(): void { this.rqText = ''; this.rq.set(''); this.pageNo.set(1); this.load(); }

  // ------------------------------------------------------------------ sort / filter
  toggleSort(c: number): void {
    const s = this.sort(); this.sort.set(!s || s.c !== c ? { c, dir: 'asc' } : s.dir === 'asc' ? { c, dir: 'desc' } : null); this.pageNo.set(1); this.load();
  }
  resetSort(): void { if (this.sort()) { this.sort.set(null); this.pageNo.set(1); this.load(); } }
  sortState(c: number): 'asc' | 'desc' | null { const s = this.sort(); return s && s.c === c ? s.dir : null; }
  hasFilter(c: number): boolean { return this.filters().some((f) => f.c === c); }
  openFilter(c: number, ev: MouseEvent): void {
    ev.stopPropagation(); const r = (ev.currentTarget as HTMLElement).getBoundingClientRect(), f = this.filters().find((x) => x.c === c);
    this.pop.set({ c, op: f?.op ?? 'contains', value: f?.value ?? '', x: Math.max(8, Math.min(r.left, window.innerWidth - 276)), y: r.bottom + 6 });
    setTimeout(() => document.querySelector<HTMLInputElement>('.rg-pop input')?.focus());
  }
  needsValue(op: FilterOp): boolean { return !OPS.find((o) => o.v === op)?.noValue; }
  applyFilter(): void {
    const p = this.pop(); if (!p) return;
    const rest = this.filters().filter((f) => f.c !== p.c);
    if (this.needsValue(p.op) && !p.value.trim()) { this.filters.set(rest); } else this.filters.set([...rest, { c: p.c, op: p.op, value: this.needsValue(p.op) ? p.value : '' }]);
    this.pop.set(null); this.pageNo.set(1); this.load();
  }
  clearFilter(c: number): void { this.filters.set(this.filters().filter((f) => f.c !== c)); this.pop.set(null); this.pageNo.set(1); this.load(); }
  clearAllFilters(): void { this.filters.set([]); this.rq.set(''); this.rqText = ''; this.sort.set(null); this.pageNo.set(1); this.load(); }
  patchPop(patch: Partial<{ op: FilterOp; value: string }>): void { const p = this.pop(); if (p) this.pop.set({ ...p, ...patch }); }

  // ------------------------------------------------------------------ resizing / scrolling
  startResize(ev: PointerEvent, c: number): void {
    ev.preventDefault(); ev.stopPropagation(); const el = ev.currentTarget as HTMLElement, startX = ev.clientX, start = this.widths()[c];
    el.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => { const w = [...this.widths()]; w[c] = Math.max(60, Math.min(900, Math.round(start + e.clientX - startX))); this.widths.set(w); const n = this.data()?.sheet.key; if (n) this.widthCache.set(n, w); };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }
  onScroll(ev: Event): void { this.scrollTop.set((ev.target as HTMLElement).scrollTop); }
  toggleWrap(): void { this.wrap.update((w) => !w); }

  // ------------------------------------------------------------------ selection & copy
  pickRow(v: RowView, ev: MouseEvent): void {
    const d = this.data(); if (!d) return; const next = new Map(this.picked()), labels = d.sheet.columns.map((c) => c.label);
    const on = !next.has(v.row.id);
    const targets = ev.shiftKey && this.anchor !== null ? this.rows().slice(Math.min(this.anchor, v.i), Math.max(this.anchor, v.i) + 1) : [v.row];
    for (const r of targets) on ? next.set(r.id, { sheet: d.sheet.key, labels, row: r }) : next.delete(r.id);
    this.anchor = v.i; this.picked.set(next);
  }
  pickPage(): void {
    const d = this.data(); if (!d) return; const next = new Map(this.picked()), labels = d.sheet.columns.map((c) => c.label);
    if (this.allOnPage()) for (const r of d.rows) next.delete(r.id); else for (const r of d.rows) next.set(r.id, { sheet: d.sheet.key, labels, row: r });
    this.picked.set(next);
  }
  clearPicked(): void { this.picked.set(new Map()); this.anchor = null; }
  selectCell(v: RowView, c: number): void { this.cell.set({ id: v.row.id, c }); }
  private tsvCell(v: unknown): string { const s = String(v ?? ''); return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
  private tsvRow(vals: unknown[]): string { return vals.map((v) => this.tsvCell(v)).join('\t'); }
  copyRow(row: GridRow, withHeaders = false): void { const d = this.data(); if (!d) return; this.copy((withHeaders ? this.tsvRow(d.sheet.columns.map((c) => c.label)) + '\n' : '') + this.tsvRow(row.v), 'Row copied'); }
  copySelectedRows(withHeaders: boolean): void {
    const groups = new Map<string, Picked[]>(); for (const p of this.picked().values()) { (groups.get(p.sheet) ?? groups.set(p.sheet, []).get(p.sheet)!).push(p); }
    const blocks: string[] = [];
    for (const list of groups.values()) { list.sort((a, b) => a.row.r - b.row.r); blocks.push([...(withHeaders ? [this.tsvRow(list[0].labels)] : []), ...list.map((p) => this.tsvRow(p.row.v))].join('\n')); }
    this.copy(blocks.join('\n\n'), `${this.picked().size} row${this.picked().size === 1 ? '' : 's'} copied`);
  }
  copyCell(): void { const s = this.selectedCell(); if (s) this.copy(s.value, 'Cell copied'); }
  private async copy(text: string, message: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); }
    catch { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } finally { t.remove(); } }
    this.toast.set(message); clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => this.toast.set(''), 1800);
  }
  onKey(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement; if (target.closest('input,select,textarea')) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'c') { ev.preventDefault(); if (this.picked().size) this.copySelectedRows(false); else this.copyCell(); return; }
    const cur = this.cell(), rows = this.rows(); if (!cur || !rows.length) return;
    let r = rows.findIndex((x) => x.id === cur.id), c = cur.c;
    switch (ev.key) { case 'ArrowDown': r++; break; case 'ArrowUp': r--; break; case 'ArrowRight': c++; break; case 'ArrowLeft': c--; break; default: return; }
    ev.preventDefault(); r = Math.min(rows.length - 1, Math.max(0, r)); c = Math.min(this.columns().length - 1, Math.max(0, c));
    this.cell.set({ id: rows[r].id, c });
    const el = this.vp?.nativeElement, h = this.rowH(); if (!el) return;
    const top = r * h, bottom = top + h;
    if (top < el.scrollTop) el.scrollTop = top; else if (bottom + HEAD_H > el.scrollTop + el.clientHeight) el.scrollTop = bottom + HEAD_H - el.clientHeight;
  }

  // ------------------------------------------------------------------ display helpers
  private termRegex(): RegExp | null { const t = this.terms(); return t.length ? new RegExp(`(${t.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi') : null; }
  private isClassColumn(col: { role?: string | null; label: string }): boolean {
    return isClassColumnHeader(col);
  }
  private cellView(raw: unknown, re: RegExp | null, isClass = false): CellView {
    const text = raw == null ? '' : String(raw);
    const num = /^-?(0|[1-9]\d{0,2}(,\d{3})*|[1-9]\d*)(\.\d+)?$/.test(text);
    const badge = isClass ? locoClassStyle(text) : null;       // colour only; `text` stays the raw value used for copy/export
    if (!re || !text) return { text, segs: null, num, badge };
    re.lastIndex = 0; if (!re.test(text)) return { text, segs: null, num, badge };
    re.lastIndex = 0;
    // split() with one capture group puts every match at an odd index
    return { text, num, badge, segs: text.split(re).map((t, i) => ({ t, hit: i % 2 === 1 })).filter((x) => x.t !== '') };
  }
  w(c: number): number { return this.widths()[c] ?? 140; }

  // ------------------------------------------------------------------ export
  openExport(kind: 'excel' | 'google'): void {
    const d = this.data(); if (!d) return;
    this.exportScope.set('all'); this.exportTitle = ''; this.gState.set('idle'); this.gResult.set(null); this.gError.set(null);
    if (kind === 'excel' && !this.hasView() && d.sheets.length === 1) { this.downloadExcel('all'); return; }
    this.exportMenu.set(kind);
    if (kind === 'google') this.api.googleStatus().subscribe({ next: (s) => this.google.set(s), error: () => { } });
  }
  closeExport(): void { if (this.gState() !== 'exporting') this.exportMenu.set(null); }
  viewCount(): number { return this.data()?.filteredTotal ?? 0; }
  downloadExcel(scope: 'all' | 'view'): void { const a = document.createElement('a'); a.href = this.api.excelUrl(this.resultSetId, scope, this.query$()); a.download = ''; document.body.appendChild(a); a.click(); a.remove(); this.exportMenu.set(null); this.toast.set(`Preparing ${scope === 'all' ? this.data()?.total.toLocaleString() : this.viewCount().toLocaleString()} rows…`); clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => this.toast.set(''), 2500); }

  connectGoogle(): void {
    const popup = window.open('', 'datapilot_google', 'width=520,height=700');
    if (!popup) { this.gError.set({ message: 'Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.' }); this.gState.set('error'); return; }
    this.gState.set('connecting'); this.gError.set(null);
    this.api.googleAuthUrl().subscribe({
      next: ({ url }) => { popup.location.href = url; const t = setInterval(() => { if (popup.closed) { clearInterval(t); this.refreshGoogle(); } }, 500); },
      error: (e: HttpErrorResponse) => { popup.close(); this.gState.set('error'); this.gError.set({ message: e.error?.error || 'Could not start Google sign-in.' }); }
    });
  }
  @HostListener('window:message', ['$event']) onMessage(ev: MessageEvent): void { if (ev.data?.type === 'datapilot-google-auth' && this.exportMenu() === 'google') this.refreshGoogle(); }
  private refreshGoogle(): void {
    this.api.googleStatus().subscribe({ next: (s) => { this.google.set(s); if (this.gState() === 'connecting') this.gState.set('idle'); if (!s.connected && this.exportMenu() === 'google' && this.gState() === 'idle') { /* user closed popup without finishing */ } } });
  }
  disconnectGoogle(): void { this.api.googleDisconnect().subscribe({ next: (s) => this.google.set(s) }); }
  runGoogleExport(): void {
    this.gState.set('exporting'); this.gError.set(null);
    this.api.googleExport(this.resultSetId, this.exportScope(), this.query$(), this.exportTitle.trim()).subscribe({
      next: (r) => { this.gResult.set(r); this.gState.set('done'); },
      error: (e: HttpErrorResponse) => {
        const code = e.error?.code as string | undefined;
        if (code === 'GOOGLE_AUTH_REQUIRED') this.google.update((g) => (g ? { ...g, connected: false } : g));
        this.gError.set({ message: e.error?.error || 'The export failed. Check that the backend is running and try again.', partialUrl: e.error?.partialUrl });
        this.gState.set(code === 'GOOGLE_AUTH_REQUIRED' ? 'idle' : 'error');
        if (code === 'GOOGLE_AUTH_REQUIRED') this.gError.set({ message: e.error.error });
      }
    });
  }

  @HostListener('document:click') onDocClick(): void { if (this.pop()) this.pop.set(null); }
  @HostListener('document:keydown.escape') onEsc(): void { this.pop.set(null); this.closeExport(); }
  trackRow = (_: number, v: RowView) => v.row.id;
  trackIdx = (i: number) => i;
}
