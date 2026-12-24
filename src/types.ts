export type WorkStatus = 'Pending' | 'Running' | 'Done';
export type Priority = 'Normal' | 'Urgent';
export type QuoteStatus = 'Draft' | 'Sent' | 'Approved' | 'Rejected';
export type TabName = 'home' | 'sites' | 'quotes';
export type FilterName = 'All' | 'Pending' | 'Running' | 'Done' | 'Late' | 'Today' | 'Tomorrow';

export type UploadProgressFn = (percent: number, stage: string) => void;

export interface SiteItem {
  id: string;
  type: 'site';
  site: string;
  location: string;
  details: string;
}

export interface TaskItem {
  id: string;
  type: 'task';
  name: string;
  site: string;
  status: WorkStatus;
  pri: Priority;
  date: string;
  note: string;
}

export interface QuoteRevision {
  date: string;
  amount: string;
  info: string;
  why: string;
}

export interface QuoteItem {
  id: string;
  type: 'quote';
  name: string;
  place: string;
  status: QuoteStatus;
  revs: QuoteRevision[];
}

export interface PdfVersion {
  asset: string; // Google Drive file ID
  url: string;   // Google Drive view link
  name: string;
  date: string;
}

export interface PdfItem {
  id: string;
  type: 'pdf';
  place: string;
  pdf_path: string; // Auto-generated in Supabase kw_pdfs.pdf_path
  files: PdfVersion[];
}

export type WorksheetItem = SiteItem | TaskItem | QuoteItem | PdfItem;

export type ItemRecord = Record<string, WorksheetItem>;

export interface AssetProvider {
  upload: (
    blob: Blob,
    filename: string,
    site: string,
    onProgress?: UploadProgressFn
  ) => Promise<{ id: string; url: string; name: string }>;
  remove: (fileId: string) => Promise<void>;
}

export type TableName = 'kw_sites' | 'kw_work' | 'kw_quotes' | 'kw_pdfs';
