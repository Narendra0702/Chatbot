import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { DatasetStatus, UploadOutcome } from '../models/chat.models';
@Injectable({providedIn:'root'})
export class ExcelService {
  private readonly apiUrl = '/api';
  constructor(private http: HttpClient) {}
  status(): Observable<DatasetStatus> { return this.http.get<DatasetStatus>(`${this.apiUrl}/status`); }
  /** Appends the file to what is already loaded (the server never replaces existing files). */
  upload(file: File): Observable<DatasetStatus & UploadOutcome> { const body = new FormData(); body.append('files',file); return this.http.post<DatasetStatus & UploadOutcome>(`${this.apiUrl}/upload`,body); }
  uploadLink(url: string): Observable<DatasetStatus & UploadOutcome> { return this.http.post<DatasetStatus & UploadOutcome>(`${this.apiUrl}/upload-link`,{url}); }
  removeFile(id: string): Observable<DatasetStatus> { return this.http.delete<DatasetStatus>(`${this.apiUrl}/files/${encodeURIComponent(id)}`); }
  clear(): Observable<DatasetStatus> { return this.http.delete<DatasetStatus>(`${this.apiUrl}/dataset`); }
  search(q: string,page=1,pageSize=20): Observable<any> { return this.http.get(`${this.apiUrl}/search`,{params:{q,page,pageSize}}); }
}
