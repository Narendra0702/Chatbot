import { Component, EventEmitter, HostListener, Input, OnInit, Output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { GoogleExportResult, GoogleStatus } from '../../models/chat.models';
import { ResultsService } from '../../services/results.service';

/** Google Sheets export for an aggregated table. Uses the same OAuth + /api/google/export endpoints as the results grid. */
@Component({
  selector: 'app-google-export-dialog', standalone: true, imports: [CommonModule, FormsModule],
  templateUrl: './google-export-dialog.component.html', styleUrl: './google-export-dialog.component.css'
})
export class GoogleExportDialogComponent implements OnInit {
  @Input({ required: true }) resultSetId!: string;
  @Input() title = '';
  @Input() rows = 0;
  @Input() sort: number | null = null;
  @Input() dir: 'asc' | 'desc' = 'desc';
  @Output() closed = new EventEmitter<void>();

  google = signal<GoogleStatus | null>(null);
  state = signal<'idle' | 'connecting' | 'exporting' | 'done' | 'error'>('idle');
  result = signal<GoogleExportResult | null>(null);
  error = signal<string | null>(null);
  name = '';

  constructor(private api: ResultsService) {}
  ngOnInit(): void { this.refresh(); }
  private refresh(): void { this.api.googleStatus().subscribe({ next: (s) => { this.google.set(s); if (this.state() === 'connecting') this.state.set('idle'); }, error: () => this.google.set({ configured: false, connected: false, email: null }) }); }
  close(): void { if (this.state() !== 'exporting') this.closed.emit(); }
  connect(): void {
    const popup = window.open('', 'datapilot_google', 'width=520,height=700');
    if (!popup) { this.error.set('Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.'); return; }
    this.state.set('connecting'); this.error.set(null);
    this.api.googleAuthUrl().subscribe({
      next: ({ url }) => { popup.location.href = url; const t = setInterval(() => { if (popup.closed) { clearInterval(t); this.refresh(); } }, 500); },
      error: (e: HttpErrorResponse) => { popup.close(); this.state.set('error'); this.error.set(e.error?.error || 'Could not start Google sign-in.'); }
    });
  }
  disconnect(): void { this.api.googleDisconnect().subscribe({ next: (s) => this.google.set(s) }); }
  run(): void {
    this.state.set('exporting'); this.error.set(null);
    this.api.googleExportAggregate(this.resultSetId, this.sort !== null, this.sort, this.dir, this.name.trim()).subscribe({
      next: (r) => { this.result.set(r); this.state.set('done'); },
      error: (e: HttpErrorResponse) => { this.error.set(e.error?.error || 'The export failed. Check that the backend is running and try again.'); this.state.set(e.error?.code === 'GOOGLE_AUTH_REQUIRED' ? 'idle' : 'error'); if (e.error?.code === 'GOOGLE_AUTH_REQUIRED') this.google.update((g) => (g ? { ...g, connected: false } : g)); }
    });
  }
  @HostListener('window:message', ['$event']) onMessage(ev: MessageEvent): void { if (ev.data?.type === 'datapilot-google-auth') this.refresh(); }
  @HostListener('document:keydown.escape') onEsc(): void { this.close(); }
}
