import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { ChatResponse } from '../models/chat.models';
@Injectable({providedIn:'root'})
export class ChatbotService {
  private readonly apiUrl = 'http://localhost:3000/api';
  constructor(private http: HttpClient) {}
  ask(question: string, history: {content:string}[] = []): Observable<ChatResponse> { return this.http.post<ChatResponse>(`${this.apiUrl}/chat`,{question,history}); }
  clear(): void {}
}
