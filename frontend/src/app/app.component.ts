import { Component, ElementRef, HostListener, OnInit, ViewChild, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { catchError, concatMap, from, map, of } from 'rxjs';
import { ChatbotService } from './services/chatbot.service';
import { ExcelService } from './services/excel.service';
import { ChatContext, ChatMessage, ChatScope, DatasetStatus, FileInfo, UploadOutcome } from './models/chat.models';
import { ResultsGridComponent } from './components/results-grid/results-grid.component';
import { AggregateTableComponent } from './components/aggregate-table/aggregate-table.component';
import { locoClassStyle } from './shared/loco-class';

const EMPTY: DatasetStatus = { loaded: false, recordCount: 0, worksheetCount: 0, worksheets: [], columns: [], files: [], fileCount: 0 };
const GREETING = 'Hello! Add one or more Excel workbooks or CSV files from the chat box (you can keep adding more later), then ask me to find records, fault frequencies or locomotives.';

@Component({ selector: 'app-root', standalone: true, imports: [CommonModule, FormsModule, ResultsGridComponent, AggregateTableComponent], templateUrl: './app.component.html' })
export class AppComponent implements OnInit {
  status = signal<DatasetStatus>(EMPTY);
  messages = signal<ChatMessage[]>([{ role: 'assistant', content: GREETING }]);
  question = ''; sheetLink = ''; busy = signal(false); uploading = signal(false); error = signal(''); attachMenu = signal(false); linkForm = signal(false);
  progress = signal<{ done: number; total: number; name: string } | null>(null);
  suggestions = ['Show fault frequency of locomotive WAP-7 loco no 12345', 'Show total faults per loco', 'Give me locomotives who face emergency braking issue', 'Find locomotive number 12345'];
  /** sheet keys the user has switched OFF; everything else (including files added later) is searched */
  excluded = signal<Set<string>>(new Set());
  openFiles = signal<Set<string>>(new Set());
  private context: ChatContext | null = null;
  readonly style = locoClassStyle;

  files = computed<FileInfo[]>(() => this.status().files ?? []);
  allSheetKeys = computed(() => this.files().flatMap((f) => f.sheets.map((s) => s.key)));
  scope = computed<ChatScope | null>(() => { const ex = this.excluded(); return ex.size ? { sheetKeys: this.allSheetKeys().filter((k) => !ex.has(k)) } : null; });
  @ViewChild('chatArea') private chatArea?: ElementRef<HTMLElement>;
  selectedSheets = computed(() => this.allSheetKeys().length - this.allSheetKeys().filter((k) => this.excluded().has(k)).length);
  allSelected = computed(() => this.excluded().size === 0);
  noneSelected = computed(() => this.allSheetKeys().length > 0 && this.selectedSheets() === 0);

  constructor(private chat: ChatbotService, private excel: ExcelService) {}
  ngOnInit(): void { this.excel.status().subscribe({ next: (s) => this.status.set(s), error: () => {} }); }
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.add-file-wrap') && !target.closest('.link-popover')) { this.attachMenu.set(false); this.linkForm.set(false); }
  }
  toggleAttachMenu(event: Event): void { event.stopPropagation(); this.attachMenu.update((open) => !open); if (this.attachMenu()) this.linkForm.set(false); }
  showLinkForm(event: Event): void { event.stopPropagation(); this.attachMenu.set(false); this.linkForm.set(true); }
  closeLinkForm(): void { this.linkForm.set(false); this.sheetLink = ''; }

  // ---------------------------------------------------------------- uploads (any number of files, appended, sent one at a time)
  onFiles(event: Event): void {
    const input = event.target as HTMLInputElement, list = Array.from(input.files ?? []);
    if (!list.length) return;
    this.attachMenu.set(false); this.error.set(''); this.uploading.set(true);
    const outcome: Required<UploadOutcome> = { added: [], skipped: [], failed: [] };
    let done = 0;
    this.progress.set({ done, total: list.length, name: list[0].name });
    from(list).pipe(
      concatMap((file) => { this.progress.set({ done, total: list.length, name: file.name }); return this.excel.upload(file).pipe(map((r) => ({ file, r })), catchError((e: HttpErrorResponse) => of({ file, r: null as null, err: this.errorMessage(e) }))); })
    ).subscribe({
      next: (x: { file: File; r: (DatasetStatus & UploadOutcome) | null; err?: string }) => {
        done++;
        if (x.r) { this.status.set(x.r); outcome.added.push(...(x.r.added ?? [])); outcome.skipped.push(...(x.r.skipped ?? [])); outcome.failed.push(...(x.r.failed ?? [])); }
        else outcome.failed.push({ name: x.file.name, error: x.err || 'Upload failed.' });
      },
      complete: () => { this.finishUpload(outcome); input.value = ''; }
    });
  }
  addLink(): void {
    const url = this.sheetLink.trim(); if (!url || this.uploading()) return;
    this.error.set(''); this.uploading.set(true);
    this.excel.uploadLink(url).subscribe({
      next: (s) => { this.status.set(s); this.linkForm.set(false); this.sheetLink = ''; this.finishUpload({ added: s.added ?? [], skipped: s.skipped ?? [], failed: s.failed ?? [] }); },
      error: (e) => { this.error.set(this.errorMessage(e)); this.uploading.set(false); }
    });
  }
  private finishUpload(o: Required<UploadOutcome>): void {
    this.uploading.set(false); this.progress.set(null);
    const lines: string[] = [];
    if (o.added.length) lines.push(`Added ${o.added.length} file${o.added.length === 1 ? '' : 's'}: ${o.added.map((a) => `${a.name} (${a.recordCount.toLocaleString()} records, ${a.sheetCount} sheet${a.sheetCount === 1 ? '' : 's'})`).join('; ')}.`);
    if (o.skipped.length) lines.push(`Skipped: ${o.skipped.map((s) => `${s.name} – ${s.reason}`).join('; ')}`);
    if (o.failed.length) lines.push(`Could not load: ${o.failed.map((f) => `${f.name} – ${f.error}`).join('; ')}`);
    if (o.failed.length && !o.added.length) this.error.set(lines.join(' '));
    if (lines.length) { const s = this.status(); lines.push(`Now searching ${s.fileCount ?? 0} file${s.fileCount === 1 ? '' : 's'} · ${s.recordCount.toLocaleString()} records.`); this.messages.update((m) => [...m, { role: 'assistant', content: lines.join('\n') }]); }
  }

  // ---------------------------------------------------------------- file manager
  removeFile(f: FileInfo): void {
    if (!confirm(`Remove "${f.name}" (${f.recordCount.toLocaleString()} records)? Results already shown from it will need to be searched again.`)) return;
    this.excel.removeFile(f.id).subscribe({
      next: (s) => { this.status.set(s); const ex = new Set(this.excluded()); for (const sh of f.sheets) ex.delete(sh.key); this.excluded.set(ex); this.context = null; if (!s.loaded) this.messages.set([{ role: 'assistant', content: 'All files removed. Add an Excel workbook or CSV to continue.' }]); else this.messages.update((m) => [...m, { role: 'assistant', content: `Removed ${f.name}.` }]); },
      error: (e) => this.error.set(this.errorMessage(e))
    });
  }
  removeDataset(): void {
    if (!confirm('Remove ALL uploaded files?')) return;
    this.excel.clear().subscribe({ next: (s) => { this.status.set(s); this.excluded.set(new Set()); this.context = null; this.messages.set([{ role: 'assistant', content: 'All files removed. Add an Excel workbook or CSV to continue.' }]); this.error.set(''); }, error: () => this.status.set(EMPTY) });
  }
  toggleOpen(id: string): void { const s = new Set(this.openFiles()); s.has(id) ? s.delete(id) : s.add(id); this.openFiles.set(s); }
  toggleAll(): void { this.excluded.set(this.allSelected() ? new Set(this.allSheetKeys()) : new Set()); }
  fileState(f: FileInfo): 'all' | 'some' | 'none' { const n = f.sheets.filter((s) => !this.excluded().has(s.key)).length; return n === f.sheets.length ? 'all' : n === 0 ? 'none' : 'some'; }
  toggleFile(f: FileInfo): void { const ex = new Set(this.excluded()), on = this.fileState(f) === 'all'; for (const s of f.sheets) on ? ex.add(s.key) : ex.delete(s.key); this.excluded.set(ex); }
  toggleSheet(key: string): void { const ex = new Set(this.excluded()); ex.has(key) ? ex.delete(key) : ex.add(key); this.excluded.set(ex); }
  isOn(key: string): boolean { return !this.excluded().has(key); }
  columnTip(f: FileInfo['sheets'][number]): string { return `${f.name} – header on row ${f.headerRow ?? '—'}\n` + f.columns.map((c) => `${c.letter}: ${c.blank ? '(blank header)' : c.label}`).join('\n'); }
  fmtSize(b: number): string { return b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`; }

  // ---------------------------------------------------------------- chat
  ask(text = this.question): void {
    const q = text.trim(); if (!q || this.busy()) return;
    if (!this.status().loaded) { this.error.set('Add an Excel workbook or CSV before asking questions.'); return; }
    this.question = ''; this.error.set(''); this.messages.update((m) => [...m, { role: 'user', content: q }]); this.busy.set(true);
    this.scrollToLatest();
    const scope = this.scope();
    this.chat.ask(q, this.messages().slice(-6).map((m) => ({ content: m.content })), scope, this.context).subscribe({
      next: (r) => {
        this.context = r.context ?? null;
        const partial = r.totalSheets && r.scopeSheets !== undefined && r.scopeSheets < r.totalSheets ? `Searched ${r.scopeSheets} of ${r.totalSheets} worksheets` : '';
        this.messages.update((m) => [...m, { role: 'assistant', content: r.answer, total: r.total, resultSetId: r.resultSetId, aggregate: r.aggregate, interpreted: r.interpreted, detail: r.detail, scopeNote: partial, query: q }]);
        this.busy.set(false);
        this.scrollToLatest();
      },
      error: (e) => { this.messages.update((m) => [...m, { role: 'assistant', content: this.errorMessage(e) }]); this.busy.set(false); this.scrollToLatest(); }
    });
  }
  clearChat(): void { this.messages.set([{ role: 'assistant', content: 'Chat cleared. What would you like to find in the workbooks?' }]); this.error.set(''); this.context = null; }
  errorMessage(e: HttpErrorResponse): string { return e.error?.error || 'Could not reach the server. Check that the backend is running and try again.'; }
  keys(record: Record<string, unknown>): string[] { return Object.keys(record).filter((k) => k !== '_source' && !k.startsWith('_')); }
  fleetSummary(m: ChatMessage): { heading: string; subheading: string; items: { loco: string; locoClass: string; total: string; faults: string }[]; footer: string } | null {
    if (m.role !== 'assistant' || m.aggregate?.mode !== 'fleet' || !m.content.includes('• Loco ')) return null;
    const lines = m.content.split('\n').map((l) => l.trim()).filter(Boolean);
    const items: { loco: string; locoClass: string; total: string; faults: string }[] = [];
    let footer = '';
    for (const line of lines.slice(1)) {
      const match = line.match(/^•\s*Loco\s+([^\s(]+)(?:\s*\(([^)]+)\))?:\s*total faults\s+(\d+)(?:\s*—\s*(.+))?$/);
      if (match) items.push({ loco: match[1], locoClass: match[2] || '', total: match[3], faults: match[4] || '' });
      else if (line.startsWith('Showing top ')) footer = line;
    }
    if (!items.length) return null;
    return {
      heading: m.aggregate.title || 'Total faults per locomotive',
      subheading: lines[0].replace(/:$/, ''),
      items,
      footer
    };
  }
  searchSummary(m: ChatMessage): { heading: string; subheading: string; locos: { id: string; locoClass: string }[]; more: string } | null {
    if (m.role !== 'assistant' || m.aggregate || !m.content.includes('Affected locomotives:')) return null;
    const [headPart, locoPart] = m.content.split('Affected locomotives:');
    const rawList = locoPart.replace(/\.$/, '').trim();
    const moreMatch = rawList.match(/,\s*and\s+(\d+\s+more)$/i);
    const more = moreMatch ? `+${moreMatch[1]} in the results grid below` : '';
    const cleanList = moreMatch ? rawList.slice(0, moreMatch.index).trim() : rawList;
    const locos = cleanList.split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
      const mm = entry.match(/^([^\s(]+)(?:\s*\(([^)]+)\))?$/);
      return mm ? { id: mm[1], locoClass: mm[2] || '' } : { id: entry, locoClass: '' };
    });
    if (!locos.length) return null;
    const countLabel = m.total !== undefined ? `${m.total.toLocaleString()} ${m.total === 1 ? 'Matching Record' : 'Matching Records'}` : 'Search Results';
    return { heading: countLabel, subheading: headPart.trim(), locos, more };
  }
  track(index: number): number { return index; }
  private scrollToLatest(): void {
    setTimeout(() => {
      const el = this.chatArea?.nativeElement;
      if (!el) return;
      const msgs = el.querySelectorAll<HTMLElement>('.message.user-message');
      const latestUser = msgs.length ? msgs[msgs.length - 1] : null;
      if (latestUser) latestUser.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }, 30);
  }
  closeAttachMenu(): void { this.attachMenu.set(false); }
}
