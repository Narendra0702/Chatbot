import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { DatasetStatus } from '../models/chat.models';
@Injectable({providedIn:'root'})
export class ExcelService {
  private readonly apiUrl = 'http://localhost:3000/api';
  constructor(private http: HttpClient) {}
  status(): Observable<DatasetStatus> { return this.http.get<DatasetStatus>(`${this.apiUrl}/status`); }
  upload(file: File): Observable<DatasetStatus> { const body = new FormData(); body.append('file',file); return this.http.post<DatasetStatus>(`${this.apiUrl}/upload`,body); }
  uploadLink(url: string): Observable<DatasetStatus> { return this.http.post<DatasetStatus>(`${this.apiUrl}/upload-link`,{url}); }
  clear(): Observable<DatasetStatus> { return this.http.delete<DatasetStatus>(`${this.apiUrl}/dataset`); }
  search(q: string,page=1,pageSize=20): Observable<any> { return this.http.get(`${this.apiUrl}/search`,{params:{q,page,pageSize}}); }
}
