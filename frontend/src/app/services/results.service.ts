import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';
import { AggregatePage, GoogleExportResult, GoogleStatus, GridPage, GridQuery } from '../models/chat.models';

@Injectable({ providedIn: 'root' })
export class ResultsService {
  private readonly api = '/api';
  constructor(private http: HttpClient) {}

  private params(q: GridQuery): HttpParams {
    let p = new HttpParams().set('page', q.page).set('pageSize', String(q.pageSize)).set('dir', q.dir);
    if (q.sheet) p = p.set('sheet', q.sheet);
    if (q.sort !== null) p = p.set('sort', q.sort);
    if (q.q) p = p.set('q', q.q);
    if (q.filters.length) p = p.set('filters', JSON.stringify(q.filters));
    return p;
  }
  page(id: string, q: GridQuery): Observable<GridPage> { return this.http.get<GridPage>(`${this.api}/results/${encodeURIComponent(id)}`, { params: this.params(q) }); }
  excelUrl(id: string, scope: 'all' | 'view', q: GridQuery): string { return `${this.api}/results/${encodeURIComponent(id)}/export?${this.params({ ...q, page: 1, pageSize: 'all' }).set('scope', scope).toString()}`; }

  aggregatePage(id: string, o: { page: number; pageSize: number; sort: number | null; dir: 'asc' | 'desc' }): Observable<AggregatePage> {
    let p = new HttpParams().set('page', o.page).set('pageSize', o.pageSize).set('dir', o.dir);
    if (o.sort !== null) p = p.set('sort', o.sort);
    return this.http.get<AggregatePage>(`${this.api}/aggregates/${encodeURIComponent(id)}`, { params: p });
  }
  drill(id: string, row: number): Observable<{ resultSetId: string; total: number; query: string }> { return this.http.post<{ resultSetId: string; total: number; query: string }>(`${this.api}/aggregates/${encodeURIComponent(id)}/drill`, { row }); }
  aggregateExcelUrl(id: string, sort: number | null, dir: 'asc' | 'desc', view: boolean): string {
    let p = new HttpParams().set('scope', view ? 'view' : 'all').set('dir', dir); if (view && sort !== null) p = p.set('sort', sort);
    return `${this.api}/results/${encodeURIComponent(id)}/export?${p.toString()}`;
  }
  googleExportAggregate(resultSetId: string, view: boolean, sort: number | null, dir: 'asc' | 'desc', title: string): Observable<GoogleExportResult> {
    return this.http.post<GoogleExportResult>(`${this.api}/google/export`, { resultSetId, scope: view ? 'view' : 'all', title, sort, dir });
  }

  googleStatus(): Observable<GoogleStatus> { return this.http.get<GoogleStatus>(`${this.api}/google/status`); }
  googleAuthUrl(): Observable<{ url: string }> { return this.http.get<{ url: string }>(`${this.api}/google/auth-url`); }
  googleDisconnect(): Observable<GoogleStatus> { return this.http.post<GoogleStatus>(`${this.api}/google/disconnect`, {}); }
  googleExport(resultSetId: string, scope: 'all' | 'view', q: GridQuery, title: string): Observable<GoogleExportResult> {
    return this.http.post<GoogleExportResult>(`${this.api}/google/export`, { resultSetId, scope, title, sheet: q.sheet, sort: q.sort, dir: q.dir, q: q.q, filters: q.filters });
  }
}
