import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { ChatContext, ChatResponse, ChatScope } from '../models/chat.models';
@Injectable({providedIn:'root'})
export class ChatbotService {
  private readonly apiUrl = '/api';
  constructor(private http: HttpClient) {}
  ask(question: string, history: {content:string}[] = [], scope: ChatScope | null = null, context: ChatContext | null = null): Observable<ChatResponse> { return this.http.post<ChatResponse>(`${this.apiUrl}/chat`,{question,history,scope,context}); }
  clear(): void {}
}
