import { Component, HostListener, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { ChatbotService } from './services/chatbot.service';
import { ExcelService } from './services/excel.service';
import { ChatMessage, DatasetStatus } from './models/chat.models';
@Component({ selector:'app-root', standalone:true, imports:[CommonModule,FormsModule], templateUrl:'./app.component.html' })
export class AppComponent implements OnInit {
  status = signal<DatasetStatus>({loaded:false,recordCount:0,worksheetCount:0,worksheets:[],columns:[]});
  messages = signal<ChatMessage[]>([{role:'assistant',content:'Hello! Add an Excel workbook or CSV from the chat box, then ask me to find records, values, or matching data.'}]);
  question=''; sheetLink=''; busy=signal(false); uploading=signal(false); error=signal(''); attachMenu=signal(false); linkForm=signal(false);
  suggestions=['Find locomotive number 12345','Show all WAP7 locomotives','Find active locomotives in Northern Railway'];
  constructor(private chat:ChatbotService,private excel:ExcelService) {}
  ngOnInit(): void { this.excel.status().subscribe({next:s=>this.status.set(s),error:()=>{}}); }
  @HostListener('document:click',['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target=event.target as HTMLElement;
    if (!target.closest('.add-file-wrap') && !target.closest('.link-popover')) { this.attachMenu.set(false); this.linkForm.set(false); }
  }
  toggleAttachMenu(event: Event): void { event.stopPropagation(); this.attachMenu.update(open=>!open); if(this.attachMenu()) this.linkForm.set(false); }
  showLinkForm(event: Event): void { event.stopPropagation(); this.attachMenu.set(false); this.linkForm.set(true); }
  closeLinkForm(): void { this.linkForm.set(false); this.sheetLink=''; }
  onFile(event: Event): void { const input=event.target as HTMLInputElement; const file=input.files?.[0]; if(!file)return; this.attachMenu.set(false); this.error.set(''); this.uploading.set(true); this.excel.upload(file).subscribe({next:s=>{this.status.set(s);this.messages.set([{role:'assistant',content:`Loaded ${s.recordCount.toLocaleString()} records from ${s.worksheetCount} worksheet(s). Ask a question about your data.`}]);this.uploading.set(false);input.value='';},error:e=>{this.error.set(this.errorMessage(e));this.uploading.set(false);input.value='';}}); }
  addLink(): void { const url=this.sheetLink.trim(); if(!url||this.uploading())return; this.error.set(''); this.uploading.set(true); this.excel.uploadLink(url).subscribe({next:s=>{this.status.set(s);this.linkForm.set(false);this.sheetLink='';this.messages.set([{role:'assistant',content:`Loaded ${s.recordCount.toLocaleString()} records from ${s.worksheetCount} worksheet(s). Ask a question about your data.`}]);this.uploading.set(false);},error:e=>{this.error.set(this.errorMessage(e));this.uploading.set(false);}}); }
  removeDataset(): void { this.excel.clear().subscribe({next:s=>{this.status.set(s);this.messages.set([{role:'assistant',content:'Dataset removed. Add an Excel workbook or CSV to continue.'}]);this.error.set('');},error:()=>{this.status.set({loaded:false,recordCount:0,worksheetCount:0,worksheets:[],columns:[]});}}); }
  ask(text=this.question): void { const q=text.trim(); if(!q||this.busy())return; if(!this.status().loaded){this.error.set('Add an Excel workbook or CSV before asking questions.');return;} this.question='';this.error.set('');this.messages.update(m=>[...m,{role:'user',content:q}]);this.busy.set(true);this.chat.ask(q,this.messages().slice(-6).map(m=>({content:m.content}))).subscribe({next:r=>{this.messages.update(m=>[...m,{role:'assistant',content:r.answer,records:r.records,total:r.total}]);this.busy.set(false);},error:e=>{this.messages.update(m=>[...m,{role:'assistant',content:this.errorMessage(e)}]);this.busy.set(false);}}); }
  clearChat(): void { this.messages.set([{role:'assistant',content:'Chat cleared. What would you like to find in the workbook?'}]);this.error.set(''); }
  errorMessage(e: HttpErrorResponse): string { return e.error?.error || 'Could not reach the server. Check that the backend is running and try again.'; }
  keys(record: Record<string,unknown>): string[] { return Object.keys(record).filter(k=>k!=='_source'&&!k.startsWith('_')); }
  track(index:number): number { return index; }
  closeAttachMenu(): void { this.attachMenu.set(false); }
}
